// Devnet tests for the demo shielded token (local network, real proofs).
//
//   make env-up && make wait-dust && make fund-wallets
//   make test-token-local
//
// The depositor deploys the token, mints to its own wallet, and sends a part
// to the payee wallet with a normal wallet-to-wallet shielded transfer.

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { WebSocket } from 'ws';
import { deployContract, submitCallTx } from '@midnight-ntwrk/midnight-js-contracts';
import { ContractState, type ContractAddress } from '@midnight-ntwrk/midnight-js-protocol/v9/compact-runtime';
import { SucceedEntirely } from '@midnight-ntwrk/midnight-js-types';
import type { EnvironmentConfiguration } from '@midnight-ntwrk/testkit-js';
import pino from 'pino';

import { getConfig } from '../config.js';
import { buildWallet, syncWallet, type MidnightWalletProvider } from '../wallet.js';
import { buildProviders, ephemeralStore, type VaultsProviders } from '../providers.js';
import {
  CompiledDemoTokenContract,
  DEMO_TOKEN_DOMAIN,
  demoTokenLedger,
  demoTokenZkConfigPath,
} from '../../contracts';
import { TEST_WALLETS } from './wallets.js';
import {
  mintNonce,
  recipientOf,
  shieldedBalance,
  tokenColor,
  waitForShieldedBalance,
  type TokenColor,
} from './coins.js';

// Required for GraphQL subscriptions in Node.js.
// @ts-expect-error WebSocket global assignment for apollo
globalThis.WebSocket = WebSocket;

const logger = pino({
  level: process.env['LOG_LEVEL'] ?? 'info',
  transport: { target: 'pino-pretty' },
});

const MINTED = 1_000_000n;
const SENT = 250_000n;

describe('demo token (devnet)', () => {
  const config = getConfig();
  if (config.networkId !== 'undeployed') throw new Error('demo-token.test.ts is for the local network only');
  const envConfig: EnvironmentConfiguration = { walletNetworkId: config.networkId, ...config };

  let depositor: MidnightWalletProvider;
  let payee: MidnightWalletProvider;
  let providers: VaultsProviders;
  let tokenAddress: ContractAddress;
  let color: TokenColor;

  const open = async (seed: string) => {
    const w = await buildWallet(logger, envConfig, { kind: 'seed', value: seed });
    await w.start(false);
    await syncWallet(logger, w.wallet, 600_000);
    return w;
  };

  beforeAll(async () => {
    depositor = await open(TEST_WALLETS.depositor);
    payee = await open(TEST_WALLETS.payee);
    providers = buildProviders(depositor, demoTokenZkConfigPath, config, ephemeralStore());
  });

  afterAll(async () => {
    await depositor?.stop();
    await payee?.stop();
  });

  it('deploys the demo token', async () => {
    const deployed = await deployContract(providers, {
      compiledContract: CompiledDemoTokenContract,
    } as unknown as Parameters<typeof deployContract>[1]);
    tokenAddress = deployed.deployTxData.public.contractAddress;
    color = tokenColor(DEMO_TOKEN_DOMAIN, tokenAddress);
    logger.info(`Demo token at ${tokenAddress}, color ${color.hex}, deploy tx ${deployed.deployTxData.public.txId}`);
    expect(tokenAddress.length).toBeGreaterThan(0);
  });

  it('mints to the depositor wallet, and its shielded balance of the color increases by the amount', async () => {
    const before = await shieldedBalance(depositor, color);
    const res = await submitCallTx(providers, {
      compiledContract: CompiledDemoTokenContract,
      contractAddress: tokenAddress,
      circuitId: 'mint',
      args: [recipientOf(depositor), MINTED, mintNonce()],
    } as unknown as Parameters<typeof submitCallTx>[1]);
    expect(res.public.status).toEqual(SucceedEntirely);
    logger.info(`Mint tx ${res.public.txId}`);

    const state = await providers.publicDataProvider.queryContractState(tokenAddress);
    expect(demoTokenLedger(state!.contractState.deserialize({ v9: ContractState }).data).mintCount).toEqual(1n);

    const after = await waitForShieldedBalance(depositor, color, before + MINTED, { logger });
    expect(after - before).toEqual(MINTED);
  });

  it('sends a part from the depositor wallet to the payee wallet (wallet-to-wallet)', async () => {
    const depositorBefore = await shieldedBalance(depositor, color);
    const payeeBefore = await shieldedBalance(payee, color);

    const receiverAddress = await payee.wallet.shielded.getAddress();
    const recipe = await depositor.wallet.transferTransaction(
      [{ type: 'shielded', outputs: [{ type: color.hex, receiverAddress, amount: SENT }] }],
      { ttl: new Date(Date.now() + 30 * 60_000) },
    );
    const txId = await depositor.wallet.submitTransaction(await depositor.wallet.finalizeRecipe(recipe));
    logger.info(`Transfer tx ${txId}`);

    expect(await waitForShieldedBalance(payee, color, payeeBefore + SENT, { logger })).toEqual(payeeBefore + SENT);
    expect(await waitForShieldedBalance(depositor, color, depositorBefore - SENT, { logger })).toEqual(
      depositorBefore - SENT,
    );
  });
});
