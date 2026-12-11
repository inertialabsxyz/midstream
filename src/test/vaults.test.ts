import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { WebSocket } from 'ws';
import {
  deployContract,
  submitCallTx,
} from '@midnight-ntwrk/midnight-js-contracts';
import { ContractState, type ContractAddress } from '@midnight-ntwrk/midnight-js-protocol/v9/compact-runtime';
import { SucceedEntirely } from '@midnight-ntwrk/midnight-js-types';
import { randomBytes } from 'node:crypto';
import {
  type EnvironmentConfiguration,
  waitForFunds,
} from '@midnight-ntwrk/testkit-js';
import pino from 'pino';

import { getConfig } from '../config.js';
import {
  type MidnightWalletProvider,
  syncWallet,
  type WalletSecret,
  buildWallet,
} from '../wallet.js';
import { buildProviders, ephemeralStore, type VaultsProviders } from '../providers.js';
import {
  CompiledVaultsContract,
  createVaultsPrivateState,
  ledger,
  zkConfigPath,
} from '../../contracts';
import { MidnightBech32m, UnshieldedAddress } from "@midnightntwrk/wallet-sdk-address-format";


// Required for GraphQL subscriptions in Node.js
// @ts-expect-error WebSocket global assignment for apollo
globalThis.WebSocket = WebSocket;

process.on('unhandledRejection', (reason, promise) => {
  console.error('UNHANDLED REJECTION:', reason);
  console.error('Promise:', promise);
});

process.on('uncaughtException', (err) => {
  console.error('UNCAUGHT EXCEPTION:', err);
});

const ALICE_LOCAL_SEED =
  '0000000000000000000000000000000000000000000000000000000000000001';
const PRIVATE_STATE_ID = 'AliceVaultsState';

const logger = pino({
  level: process.env['LOG_LEVEL'] ?? 'info',
  transport: { target: 'pino-pretty' },
});

const network = process.env['MIDNIGHT_NETWORK'] ?? 'local';

function resolveSecret(net: string): WalletSecret {
  if (net === 'local') return { kind: 'seed', value: ALICE_LOCAL_SEED };

  const upper = net.toUpperCase();
  const mnemonicEnv = `MIDNIGHT_${upper}_MNEMONIC`;
  const seedEnv = `MIDNIGHT_${upper}_SEED`;
  const mnemonic = process.env[mnemonicEnv]?.trim().replace(/\s+/g, ' ');
  const seedHex = process.env[seedEnv]?.trim();

  if (mnemonic && seedHex) {
    throw new Error(
      `Set only one of ${mnemonicEnv} or ${seedEnv} (both are defined).`,
    );
  }
  if (mnemonic) {
    return { kind: 'mnemonic', value: mnemonic };
  }
  if (seedHex) {
    if (!/^[0-9a-fA-F]+$/.test(seedHex) || seedHex.length % 2 !== 0) {
      throw new Error(
        `${seedEnv} must be a hex string of even length (no 0x prefix).`,
      );
    }
    return { kind: 'seed', value: seedHex };
  }
  throw new Error(
    `Either ${mnemonicEnv} or ${seedEnv} is required for network '${net}'. ` +
      `Set one in .env.${net} or the shell.`,
  );
}

describe(`Vaults Contract (${network})`, () => {
  let wallet: MidnightWalletProvider;
  let providers: VaultsProviders;
  let contractAddress: ContractAddress;

  const config = getConfig();
  const secret = resolveSecret(network);
  const isRemote = network !== 'local';
  const syncTimeoutMs = Number(
    process.env['MIDNIGHT_SYNC_TIMEOUT_MS'] ??
      (isRemote ? 60 * 60_000 : 10 * 60_000),
  );

  async function queryLedger(p: VaultsProviders) {
    const read = await p.publicDataProvider.queryContractState(contractAddress);
    expect(read).not.toBeNull();
    return ledger(read!.contractState.deserialize({ v9: ContractState }).data);
  }

  beforeAll(async () => {
    const envConfig: EnvironmentConfiguration = {
      walletNetworkId: config.networkId,
      networkId: config.networkId,
      indexer: config.indexer,
      indexerWS: config.indexerWS,
      node: config.node,
      nodeWS: config.nodeWS,
      faucet: config.faucet,
      proofServer: config.proofServer,
    };

    wallet = await buildWallet(logger, envConfig, secret);
    // false: skip testkit's built-in funds wait (hard-coded 90 s sync timeout); syncWallet below waits as long as needed.
    await wallet.start(false);
    await syncWallet(logger, wallet.wallet, syncTimeoutMs);

    if (isRemote) {
      // NIGHT→DUST registration. Seed is pre-funded via the faucet page; idempotent.
      const nightBalance = await waitForFunds(
        wallet.wallet,
        envConfig,
        false,
        wallet.unshieldedKeystore,
      );
      logger.info(`Wallet NIGHT balance on '${network}': ${nightBalance}`);
    }

    providers = buildProviders(wallet, zkConfigPath, config, ephemeralStore());

    logger.info(`Providers initialized on '${network}'. Ready to test!`);
  });

  afterAll(async () => {
    if (wallet) {
      logger.info('Stopping wallet...');
      await wallet.stop();
    }
  });

  // A circuit compares `now` with the block time, and `now` must not be after
  // it. The block that includes the transaction comes later than this call,
  // so a time a little before the clock is safe.
  const nowSeconds = () => BigInt(Math.floor(Date.now() / 1000)) - 30n;

  const TOTAL = 1_000_000n;
  // The payee is a new address. This test does not need its wallet: it reads the
  // payments from the ledger state of the vault.
  const payee = { bytes: new Uint8Array(randomBytes(32)) };
  let alice: { bytes: Uint8Array };
  let vaultId: bigint;

  const call = (circuitId: 'createVault' | 'claim' | 'cancel', args: unknown[]) =>
    submitCallTx(providers, {
      compiledContract: CompiledVaultsContract,
      contractAddress,
      privateStateId: PRIVATE_STATE_ID,
      circuitId,
      args,
    } as unknown as Parameters<typeof submitCallTx>[1]);

  it('Deploys the contract', async () => {
    const deployed = await deployContract(providers, {
      compiledContract: CompiledVaultsContract,
      privateStateId: PRIVATE_STATE_ID,
      // A test: a random depositor key, not recoverable. A DApp gives
      // vaultsSecretKeyFrom(root) (docs/AUDIT.md, LP-06).
      initialPrivateState: createVaultsPrivateState(new Uint8Array(randomBytes(32))),
    });
    contractAddress = deployed.deployTxData.public.contractAddress;
    logger.info(`Contract deployed at: ${contractAddress}`);
    expect(contractAddress.length).toBeGreaterThan(0);

    const state = await queryLedger(providers);
    expect(state.vaults.isEmpty()).toBe(true);
    expect(state.nextVaultId).toEqual(0n);

    const bech32 = wallet.unshieldedKeystore.getBech32Address().asString();
    const decoded = UnshieldedAddress.codec.decode(config.networkId, MidnightBech32m.parse(bech32));
    alice = { bytes: new Uint8Array(decoded.data) };
  });

  it('Creates a vault and takes the NIGHT', async () => {
    // The release started 10 minutes ago and continues for 1 hour more.
    const now = nowSeconds();
    const res = await call('createVault', [payee, alice, TOTAL, now - 600n, now + 3600n]);
    expect(res.public.status).toEqual(SucceedEntirely);
    vaultId = res.private.result as bigint;

    const state = await queryLedger(providers);
    const v = state.vaults.lookup(vaultId);
    expect(v.total).toEqual(TOTAL);
    expect(v.claimed).toEqual(0n);
    expect(v.payee.bytes).toEqual(payee.bytes);
  });

  it('Pays the payee what is due', async () => {
    const res = await call('claim', [vaultId, nowSeconds()]);
    expect(res.public.status).toEqual(SucceedEntirely);
    const paid = res.private.result as bigint;
    logger.info(`Claim paid ${paid} STAR to the payee`);
    // About 10 of 70 minutes are released.
    expect(paid).toBeGreaterThan(0n);
    expect(paid).toBeLessThan(TOTAL / 2n);

    const state = await queryLedger(providers);
    expect(state.vaults.lookup(vaultId).claimed).toEqual(paid);
  });

  it('Lets the depositor cancel and deletes the vault', async () => {
    const res = await call('cancel', [vaultId, nowSeconds()]);
    expect(res.public.status).toEqual(SucceedEntirely);

    const state = await queryLedger(providers);
    expect(state.vaults.member(vaultId)).toBe(false);
  });
});
