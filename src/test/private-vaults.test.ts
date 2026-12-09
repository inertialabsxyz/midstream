// Devnet tests for the private timed vault, Phase 2 version (local network,
// real proofs).
//
//   make env-up && make wait-dust && make fund-wallets
//   make test-private-local
//
// The depositor wallet makes all the calls: in Phase 2 only the depositor has
// the note. The payouts go to the payee wallet. The test recovers the mt_index
// of each vault coin and change coin from the indexer (plan.md fact 16), and
// records the proof time of each call.

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { WebSocket } from 'ws';
import { deployContract, submitCallTx } from '@midnight-ntwrk/midnight-js-contracts';
import type { ContractAddress } from '@midnight-ntwrk/midnight-js-protocol/v9/compact-runtime';
import { SucceedEntirely, type ProofProvider } from '@midnight-ntwrk/midnight-js-types';
import type { EnvironmentConfiguration } from '@midnight-ntwrk/testkit-js';
import pino from 'pino';

import { getConfig } from '../config.js';
import { buildWallet, syncWallet, type MidnightWalletProvider } from '../wallet.js';
import { buildProviders, type VaultsProviders } from '../providers.js';
import {
  CompiledDemoTokenContract,
  CompiledPrivateVaultsContract,
  DEMO_TOKEN_DOMAIN,
  type Note,
  createPrivateVaultsPrivateState,
  demoTokenZkConfigPath,
  privateVaultsZkConfigPath,
  random32,
} from '../../contracts';
import { TEST_WALLETS } from './wallets.js';
import {
  contractCoinMtIndex,
  encryptionKeys,
  freshCoin,
  mintNonce,
  recipientOf,
  shieldedBalance,
  tokenColor,
  waitForShieldedBalance,
  type TokenColor,
  type TxWithOutputs,
} from './coins.js';

// Required for GraphQL subscriptions in Node.js.
// @ts-expect-error WebSocket global assignment for apollo
globalThis.WebSocket = WebSocket;

const logger = pino({
  level: process.env['LOG_LEVEL'] ?? 'info',
  transport: { target: 'pino-pretty' },
});

const PRIVATE_STATE_ID = 'privateVaultsDepositor';
const MINTED = 10_000_000n;
const TOTAL = 1_000_000n;
// The release period of the first vault, in seconds.
const PERIOD = 360n;

// A circuit compares `now` with the block time. The block comes after the
// call, so a time a little before the clock is safe.
const nowSeconds = () => BigInt(Math.floor(Date.now() / 1000)) - 30n;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Prints a measurement at once. The pino transport writes in a worker, and
 * it can lose its last lines when the test process stops.
 */
const record = (msg: string) => console.log(`RESULT ${msg}`);

describe('private vault, Phase 2 (devnet)', () => {
  const config = getConfig();
  if (config.networkId !== 'undeployed') throw new Error('private-vaults.test.ts is for the local network only');
  const envConfig: EnvironmentConfiguration = { walletNetworkId: config.networkId, ...config };

  let depositor: MidnightWalletProvider;
  let payee: MidnightWalletProvider;
  let tokenProviders: VaultsProviders;
  let providers: VaultsProviders;
  let vaultAddress: ContractAddress;
  let color: TokenColor;
  /** Proof time in ms for each proved call, in sequence. */
  const proofTimes: { label: string; ms: number }[] = [];
  let currentLabel = '';

  /** A proof provider that records the time of each proof. */
  const timed = (p: ProofProvider): ProofProvider => ({
    supportedEras: p.supportedEras,
    proveTx: async (...args: Parameters<ProofProvider['proveTx']>) => {
      const t0 = Date.now();
      const out = await p.proveTx(...args);
      proofTimes.push({ label: currentLabel, ms: Date.now() - t0 });
      return out;
    },
  } as ProofProvider);

  const open = async (seed: string) => {
    const w = await buildWallet(logger, envConfig, { kind: 'seed', value: seed });
    await w.start(false);
    await syncWallet(logger, w.wallet, 600_000);
    return w;
  };

  const party = (w: MidnightWalletProvider) => ({
    coinKey: recipientOf(w),
    // Phase 5 sets the X25519 key. Phase 2 does not use it.
    encKey: random32(),
  });

  /** Calls a circuit of the vault. The payee gets payouts, so its encryption key is in the mapping. */
  const call = async (label: string, circuitId: 'createVault' | 'claim' | 'cancel', args: unknown[]) => {
    currentLabel = label;
    const res = await submitCallTx(providers, {
      compiledContract: CompiledPrivateVaultsContract,
      contractAddress: vaultAddress,
      privateStateId: PRIVATE_STATE_ID,
      circuitId,
      args,
      additionalCoinEncPublicKeyMappings: encryptionKeys(payee),
    } as unknown as Parameters<typeof submitCallTx>[1]);
    expect(res.public.status).toEqual(SucceedEntirely);
    record(`${label}: tx ${res.public.txId}`);
    return res;
  };

  /** Recovers the mt_index of a vault coin, and puts the note in the private state. */
  const track = async (res: { public: unknown }, note: Note) => {
    const index = await contractCoinMtIndex(config.indexer, res.public as TxWithOutputs, note.coin, vaultAddress);
    await providers.privateStateProvider.forContract(vaultAddress).set(PRIVATE_STATE_ID, createPrivateVaultsPrivateState(note, index));
    record(`note claimed=${note.claimed}, coin value=${note.coin.value}, mt_index=${index}`);
    return index;
  };

  beforeAll(async () => {
    depositor = await open(TEST_WALLETS.depositor);
    payee = await open(TEST_WALLETS.payee);
    tokenProviders = buildProviders(depositor, demoTokenZkConfigPath, config);
    const p = buildProviders(depositor, privateVaultsZkConfigPath, config);
    providers = { ...p, proofProvider: timed(p.proofProvider) };
  });

  afterAll(async () => {
    if (proofTimes.length > 0) {
      record(`PROOF TIMES: ${proofTimes.map((t) => `${t.label}=${t.ms}ms`).join(', ')}`);
    }
    await depositor?.stop();
    await payee?.stop();
  });

  it('deploys the demo token and mints to the depositor', async () => {
    const token = await deployContract(tokenProviders, {
      compiledContract: CompiledDemoTokenContract,
    } as unknown as Parameters<typeof deployContract>[1]);
    color = tokenColor(DEMO_TOKEN_DOMAIN, token.deployTxData.public.contractAddress);
    const before = await shieldedBalance(depositor, color);
    await submitCallTx(tokenProviders, {
      compiledContract: CompiledDemoTokenContract,
      contractAddress: token.deployTxData.public.contractAddress,
      circuitId: 'mint',
      args: [recipientOf(depositor), MINTED, mintNonce()],
    } as unknown as Parameters<typeof submitCallTx>[1]);
    await waitForShieldedBalance(depositor, color, before + MINTED, { logger });
  });

  it('deploys the private vault', async () => {
    const deployed = await deployContract(providers, {
      compiledContract: CompiledPrivateVaultsContract,
      privateStateId: PRIVATE_STATE_ID,
      initialPrivateState: createPrivateVaultsPrivateState(),
    } as unknown as Parameters<typeof deployContract>[1]);
    vaultAddress = deployed.deployTxData.public.contractAddress;
    logger.info(`Private vault at ${vaultAddress}`);
  });

  describe('create, claim two times, claim the rest', () => {
    let note: Note;
    let payeeStart: bigint;

    it('creates a vault with a fresh coin', async () => {
      payeeStart = await shieldedBalance(payee, color);
      const start = nowSeconds();
      note = {
        coin: freshCoin(color, TOTAL),
        total: TOTAL,
        claimed: 0n,
        start,
        end: start + PERIOD,
        payee: party(payee),
        depositor: party(depositor),
        rho: random32(),
        salt: random32(),
      };
      const res = await call('createVault', 'createVault', [note]);
      await track(res, note);
    });

    const claimOnce = async (label: string) => {
      const payeeBefore = await shieldedBalance(payee, color);
      const res = await call(label, 'claim', [nowSeconds()]);
      const next = res.private.result as Note;
      const due = next.claimed - note.claimed;
      record(`${label}: paid ${due} to the payee`);
      expect(due).toBeGreaterThan(0n);
      // The payee wallet balance increases by exactly the amount due.
      expect(await waitForShieldedBalance(payee, color, payeeBefore + due, { logger })).toEqual(payeeBefore + due);
      note = next;
      if (note.claimed < note.total) await track(res, note);
      return due;
    };

    it('claim 1 pays the payee what is due', async () => {
      await sleep(20_000);
      await claimOnce('claim1');
    });

    it('claim 2 spends the change coin of claim 1 (mt_index recovery)', async () => {
      await sleep(20_000);
      await claimOnce('claim2');
    });

    it('claims the rest after the end, and the payee has all of the total', async () => {
      const wait = Number(note.end + 31n) * 1000 - Date.now();
      if (wait > 0) {
        logger.info(`Wait ${Math.round(wait / 1000)} s for the end of the period`);
        await sleep(wait);
      }
      await claimOnce('claim3');
      expect(note.claimed).toEqual(TOTAL);
      expect(await shieldedBalance(payee, color)).toEqual(payeeStart + TOTAL);
    });
  });

  it('cancel with two payouts (measurement): pays the payee what is due and refunds the rest', async () => {
    const start = nowSeconds() - 600n;
    const note: Note = {
      coin: freshCoin(color, TOTAL),
      total: TOTAL,
      claimed: 0n,
      start,
      end: start + 3600n,
      payee: party(payee),
      depositor: party(depositor),
      rho: random32(),
      salt: random32(),
    };
    await track(await call('createVault2', 'createVault', [note]), note);

    const payeeBefore = await shieldedBalance(payee, color);
    const depositorBefore = await shieldedBalance(depositor, color);
    try {
      await call('cancel', 'cancel', [nowSeconds()]);
    } catch (e) {
      record(`cancel: failed: ${String((e as Error).message)}`);
      throw e;
    }
    record('cancel: succeeded');
    const payeeAfter = await waitForShieldedBalance(payee, color, (b) => b > payeeBefore, { logger });
    const depositorAfter = await waitForShieldedBalance(depositor, color, (b) => b > depositorBefore, { logger });
    const due = payeeAfter - payeeBefore;
    const refund = depositorAfter - depositorBefore;
    record(`cancel: payee got ${due}, depositor got ${refund}`);
    expect(due + refund).toEqual(TOTAL);
    expect(due).toBeGreaterThan(0n);
    expect(refund).toBeGreaterThan(0n);
  });
});
