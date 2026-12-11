// Devnet tests for the private timed vault, Phase 6 version (local network,
// real proofs).
//
//   make env-up && make wait-dust && make fund-wallets
//   make test-private-local
//
// Phase 2 flow: the depositor wallet creates a vault and claims it three
// times. The payouts go to the payee wallet. The test recovers the mt_index of
// each vault coin and change coin from the indexer (plan.md fact 16), and
// records the proof time of each call.
//
// Phase 3 races: two wallets (depositor and outsider) submit transactions
// that were made from the same ledger state. Each wallet has its own private
// state store. A barrier in the proof provider holds each proved transaction
// until all transactions of the race are proved, so that the wallets submit
// them at almost the same time.
//
// Phase 6: after payee claims, the depositor follows the vault from its
// first note with only public data (src/private-vault-scan.ts followVault),
// and cancels.
//
// Phase 5: createVault writes the sealed note. The payee and the depositor
// find their vaults with only the chain and their seed keys
// (src/private-vault-scan.ts).
//
// Phase 4: the depositor cancels one vault and the payee cancels another.
// The payout to the party that is not the caller needs its encryption key
// in `additionalCoinEncPublicKeyMappings` (plan.md fact 18).

import { randomBytes } from 'node:crypto';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { WebSocket } from 'ws';
import { deployContract, submitCallTx } from '@midnight-ntwrk/midnight-js-contracts';
import type { ContractAddress } from '@midnight-ntwrk/midnight-js-protocol/v9/compact-runtime';
import { SucceedEntirely, type ProofProvider } from '@midnight-ntwrk/midnight-js-types';
import type { EnvironmentConfiguration } from '@midnight-ntwrk/testkit-js';
import pino from 'pino';

import { getConfig } from '../config.js';
import { buildWallet, syncWallet, type MidnightWalletProvider } from '../wallet.js';
import { buildProviders, ephemeralStore, type VaultsProviders } from '../providers.js';
import {
  CompiledDemoTokenContract,
  CompiledPrivateVaultsContract,
  DEMO_TOKEN_DOMAIN,
  type Note,
  createPrivateVaultsPrivateState,
  demoTokenZkConfigPath,
  privateVaultsZkConfigPath,
  privateVaultsPureCircuits,
  releasedAt,
  nullifierOf,
  random32,
  sealNote,
  SEALED_SIZE,
  encryptionKeysFromSeed,
  type EncryptionKeys,
} from '../../contracts';
import { type ChainVault, type VaultState, findVaultsOnChain } from '../private-vault-scan.js';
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

describe('private vault, Phase 3 (devnet)', () => {
  const config = getConfig();
  if (config.networkId !== 'undeployed') throw new Error('private-vaults.test.ts is for the local network only');
  const envConfig: EnvironmentConfiguration = { walletNetworkId: config.networkId, ...config };

  let depositor: MidnightWalletProvider;
  let payee: MidnightWalletProvider;
  let outsider: MidnightWalletProvider;
  let tokenProviders: VaultsProviders;
  let providers: VaultsProviders;
  let payeeProviders: VaultsProviders;
  let outsiderProviders: VaultsProviders;
  let vaultAddress: ContractAddress;
  let color: TokenColor;
  /** Proof time in ms for each proved call, in sequence. */
  const proofTimes: { label: string; ms: number }[] = [];
  let currentLabel = '';
  /** While a race runs: each proof waits here until all proofs of the race are done. */
  let barrier: (() => Promise<void>) | undefined;

  /**
   * A barrier for n parties. A call that fails before its proof also arrives
   * (see `race`), so that the other calls do not wait for all time.
   */
  const makeBarrier = (n: number) => {
    let arrived = 0;
    let release!: () => void;
    const all = new Promise<void>((resolve) => (release = resolve));
    return () => {
      arrived += 1;
      if (arrived >= n) release();
      return all;
    };
  };

  /** A proof provider that records the time of each proof, and waits at the barrier. */
  const timed = (p: ProofProvider, who: string): ProofProvider => ({
    supportedEras: p.supportedEras,
    proveTx: async (...args: Parameters<ProofProvider['proveTx']>) => {
      const label = currentLabel || who;
      const t0 = Date.now();
      const out = await p.proveTx(...args);
      proofTimes.push({ label, ms: Date.now() - t0 });
      if (barrier) await barrier();
      return out;
    },
  } as ProofProvider);

  const open = async (seed: string) => {
    const w = await buildWallet(logger, envConfig, { kind: 'seed', value: seed });
    await w.start(false);
    await syncWallet(logger, w.wallet, 600_000);
    return w;
  };

  /** The X25519 keys of each wallet, from its seed (Phase 5). */
  const encKeys = new Map<MidnightWalletProvider, EncryptionKeys>();
  const party = (w: MidnightWalletProvider) => ({
    coinKey: recipientOf(w),
    encKey: encKeys.get(w)!.publicKey,
  });

  /**
   * Calls a circuit of the vault with the providers of one wallet (the
   * depositor if not given). The payee gets payouts, so its encryption key is
   * in the mapping.
   */
  const call = async (label: string, circuitId: 'createVault' | 'claim' | 'cancel', args: unknown[], by?: VaultsProviders) => {
    if (!barrier) currentLabel = label;
    // createVault also takes the sealed note (Phase 5). A test can give its own.
    if (circuitId === 'createVault' && args.length === 1) args = [args[0], sealNote(args[0] as Note, vaultAddress)];
    const res = await submitCallTx(by ?? providers, {
      compiledContract: CompiledPrivateVaultsContract,
      contractAddress: vaultAddress,
      privateStateId: PRIVATE_STATE_ID,
      circuitId,
      args,
      additionalCoinEncPublicKeyMappings: encryptionKeys(payee, depositor, outsider),
    } as unknown as Parameters<typeof submitCallTx>[1])
      .catch((e: unknown) => {
        // String() shows the full chain of a FiberFailure, with the node code.
        record(`${label}: failed: ${String(e).replace(/\s+/g, ' ').slice(0, 1500)}`);
        throw e;
      })
      .finally(() => {
        if (!barrier) currentLabel = '';
      });
    expect(res.public.status).toEqual(SucceedEntirely);
    record(`${label}: tx ${res.public.txId} block ${res.public.blockHeight}`);
    return res;
  };

  /** Labels of the calls that the DApp retried after FailFallible. */
  const retried: string[] = [];

  /**
   * The DApp behavior for a race (decision for Phase 3: upgrade, and retry).
   * If the transaction ends with FailFallible, nothing of the fallible part is
   * on chain, and the tokens did not move: only the fee is lost. If the node
   * rejects the transaction at submission (for example "guaranteed execution
   * would fail: ran out of gas budget"), nothing is on chain and no fee is
   * lost. In both cases, build the call again from the new ledger state and
   * submit it one more time. A different error (for example "The note is
   * already spent") is not retried.
   */
  const callWithRetry = async (label: string, circuitId: 'createVault' | 'claim' | 'cancel', args: unknown[], by?: VaultsProviders) => {
    try {
      return await call(label, circuitId, args, by);
    } catch (e) {
      const reason = String(e).includes("'FailFallible'") ? 'FailFallible' : String(e).includes('submitTx rejected') ? 'rejected at submission' : undefined;
      if (!reason) throw e;
      retried.push(`${label} (${reason})`);
      record(`${label}: ${reason}, retry from the new state`);
      // The wallet must see that the coins of the failed part are free again.
      await sleep(15_000);
      return call(`${label}-retry`, circuitId, args, by);
    }
  };

  /** Puts a note and the mt_index of its coin in the private state of each wallet in `to`. */
  const give = async (note: Note, index: bigint, ...to: VaultsProviders[]) => {
    for (const p of to.length ? to : [providers]) {
      await p.privateStateProvider.forContract(vaultAddress).set(PRIVATE_STATE_ID, createPrivateVaultsPrivateState(note, index));
    }
  };

  /** Recovers the mt_index of a vault coin, and puts the note in the private state. */
  const track = async (res: { public: unknown }, note: Note, ...to: VaultsProviders[]) => {
    const index = await contractCoinMtIndex(config.indexer, res.public as TxWithOutputs, note.coin, vaultAddress);
    await give(note, index, ...to);
    record(`note claimed=${note.claimed}, coin value=${note.coin.value}, mt_index=${index}`);
    return index;
  };

  /**
   * Runs calls at the same time. Each call is made from the same ledger
   * state, because no call is submitted before all are proved.
   */
  const race = async <T>(calls: (() => Promise<T>)[]) => {
    const b = makeBarrier(calls.length);
    barrier = b;
    try {
      return await Promise.allSettled(
        calls.map((c) =>
          c().catch((e: unknown) => {
            void b();
            throw e;
          }),
        ),
      );
    } finally {
      barrier = undefined;
      currentLabel = '';
    }
  };

  /** A new note for a vault that started 10 minutes ago and ends in 50 minutes. */
  const runningNote = (from: MidnightWalletProvider): Note => {
    const start = nowSeconds() - 600n;
    return {
      coin: freshCoin(color, TOTAL),
      total: TOTAL,
      claimed: 0n,
      start,
      end: start + 3600n,
      payee: party(payee),
      depositor: party(from),
      rho: random32(),
      salt: random32(),
    };
  };

  beforeAll(async () => {
    depositor = await open(TEST_WALLETS.depositor);
    payee = await open(TEST_WALLETS.payee);
    outsider = await open(TEST_WALLETS.outsider);
    encKeys.set(depositor, encryptionKeysFromSeed(TEST_WALLETS.depositor));
    encKeys.set(payee, encryptionKeysFromSeed(TEST_WALLETS.payee));
    encKeys.set(outsider, encryptionKeysFromSeed(TEST_WALLETS.outsider));
    tokenProviders = buildProviders(depositor, demoTokenZkConfigPath, config, ephemeralStore());
    const vaultProviders = (w: MidnightWalletProvider, who: string) => {
      const p = buildProviders(w, privateVaultsZkConfigPath, config, ephemeralStore());
      return { ...p, proofProvider: timed(p.proofProvider, who) };
    };
    providers = vaultProviders(depositor, 'depositor');
    payeeProviders = vaultProviders(payee, 'payee');
    outsiderProviders = vaultProviders(outsider, 'outsider');
  });

  afterAll(async () => {
    if (proofTimes.length > 0) {
      record(`RETRIES: ${retried.length ? retried.join(', ') : 'none'}`);
      record(`PROOF TIMES: ${proofTimes.map((t) => `${t.label}=${t.ms}ms`).join(', ')}`);
    }
    await depositor?.stop();
    await payee?.stop();
    await outsider?.stop();
  });

  it('deploys the demo token and mints to the depositor and the outsider', async () => {
    const token = await deployContract(tokenProviders, {
      compiledContract: CompiledDemoTokenContract,
    } as unknown as Parameters<typeof deployContract>[1]);
    color = tokenColor(DEMO_TOKEN_DOMAIN, token.deployTxData.public.contractAddress);
    for (const w of [depositor, outsider]) {
      const before = await shieldedBalance(w, color);
      await submitCallTx(tokenProviders, {
        compiledContract: CompiledDemoTokenContract,
        contractAddress: token.deployTxData.public.contractAddress,
        circuitId: 'mint',
        args: [recipientOf(w), MINTED, mintNonce()],
        additionalCoinEncPublicKeyMappings: encryptionKeys(w),
      } as unknown as Parameters<typeof submitCallTx>[1]);
      await waitForShieldedBalance(w, color, before + MINTED, { logger });
    }
  });

  it('deploys the private vault', async () => {
    const deployed = await deployContract(providers, {
      compiledContract: CompiledPrivateVaultsContract,
      privateStateId: PRIVATE_STATE_ID,
      initialPrivateState: createPrivateVaultsPrivateState(),
    } as unknown as Parameters<typeof deployContract>[1]);
    vaultAddress = deployed.deployTxData.public.contractAddress;
    // Each wallet has its own private state store. A call needs a private
    // state, also when the circuit does not read it (createVault).
    for (const p of [payeeProviders, outsiderProviders]) {
      await p.privateStateProvider.forContract(vaultAddress).set(PRIVATE_STATE_ID, createPrivateVaultsPrivateState());
    }
    logger.info(`Private vault at ${vaultAddress}`);
  });

  // Phase 5: the payee and the depositor find their vaults from the chain
  // only. These tests run first, so that the vaults of this deploy are known.
  /** Finds the vaults of wallet `w` from the chain, with only its keys (Phases 5 and 6). */
  const scan = (w: MidnightWalletProvider, p: VaultsProviders) =>
    findVaultsOnChain(p.publicDataProvider, config.indexerWS, vaultAddress, {
      keys: encKeys.get(w)!,
      coinKey: recipientOf(w).bytes,
      acceptedColors: [color.bytes],
    });
  const commitmentHex = (n: Note) => Buffer.from(privateVaultsPureCircuits.noteCommitment(n)).toString('hex');
  const show = (f: ChainVault) =>
    `${f.role} total=${f.note.total} first mt_index=${f.firstCoinIndex} ${f.state.status} after ${f.state.claims} claim(s)` +
    (f.state.status === 'open' ? `, current claimed=${f.state.note.claimed} mt_index=${f.state.coinIndex}` : '');

  describe('encrypted delivery (Phase 5)', () => {
    /** The notes that the depositor made in this describe, for the checks after each scan. */
    const made: Note[] = [];

    it('the payee, with only the chain and its keys, finds the vault, verifies it, and claims', async () => {
      const note = runningNote(depositor);
      const res = await call('deliveryCreate', 'createVault', [note]);
      made.push(note);
      // The payee has no data from the depositor: an empty private state.
      await payeeProviders.privateStateProvider.forContract(vaultAddress).set(PRIVATE_STATE_ID, createPrivateVaultsPrivateState());
      const found = await scan(payee, payeeProviders);
      record(`payee scan: ${found.length} vault(s): ${found.map(show).join('; ')}`);
      const open = found.filter((f) => f.role === 'payee' && f.state.status === 'open' && f.state.claims === 0);
      expect(open).toHaveLength(1);
      const v = open[0]!;
      // The test checks what the payee found against what the depositor made.
      expect(v.note).toEqual(note);
      expect(v.txIdentifiers).toContain(res.public.txId);
      expect(v.firstCoinIndex).toEqual(await contractCoinMtIndex(config.indexer, res.public as TxWithOutputs, note.coin, vaultAddress));

      await give(v.note, v.firstCoinIndex, payeeProviders);
      const payeeBefore = await shieldedBalance(payee, color);
      const claimed = await call('deliveryClaim', 'claim', [nowSeconds()], payeeProviders);
      const next = claimed.private.result as Note;
      const due = next.claimed;
      expect(due).toBeGreaterThan(0n);
      expect(await waitForShieldedBalance(payee, color, payeeBefore + due, { logger })).toEqual(payeeBefore + due);
      record(`deliveryClaim: the payee claimed ${due} with the note from the chain`);
    });

    it('a vault with a garbage ciphertext is ignored by the scan, and the scan does not fail', async () => {
      const note = { ...runningNote(depositor), total: 1000n, coin: freshCoin(color, 1000n) };
      const garbage = new Uint8Array(randomBytes(SEALED_SIZE));
      garbage[SEALED_SIZE - 1] = 1;
      await call('garbageCreate', 'createVault', [note, garbage]);
      for (const [w, p] of [[payee, payeeProviders], [depositor, providers]] as const) {
        const found = await scan(w, p);
        expect(found.map((f) => commitmentHex(f.note))).not.toContain(commitmentHex(note));
      }
      record('garbageCreate: the payee scan and the depositor scan ignored it');
    });

    it('the depositor recovers all its vaults from the inbox with only its keys', async () => {
      // A second vault, to a different payee (the outsider).
      const toOutsider = { ...runningNote(depositor), payee: party(outsider) };
      await call('deliveryCreate2', 'createVault', [toOutsider]);
      made.push(toOutsider);
      // The private state of the depositor is deleted.
      const store = providers.privateStateProvider.forContract(vaultAddress);
      await store.remove(PRIVATE_STATE_ID);
      try {
        expect(await store.get(PRIVATE_STATE_ID)).toBeNull();
        const found = await scan(depositor, providers);
        record(`depositor scan: ${found.length} vault(s): ${found.map(show).join('; ')}`);
        expect(found.every((f) => f.role === 'depositor')).toBe(true);
        expect(found.map((f) => commitmentHex(f.note)).sort()).toEqual(made.map(commitmentHex).sort());
        // The outsider finds only the vault to it.
        const outsiderFound = await scan(outsider, outsiderProviders);
        expect(outsiderFound.map((f) => commitmentHex(f.note))).toEqual([commitmentHex(toOutsider)]);
      } finally {
        // The later tests use the depositor private state again.
        await store.set(PRIVATE_STATE_ID, createPrivateVaultsPrivateState());
      }
    });
  });

  // PHASE3_ONLY=1 skips this flow (about 6 minutes) while the races are examined.
  describe.skipIf(process.env['PHASE3_ONLY'] === '1')('create, claim two times, claim the rest', () => {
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

  describe('races (Phase 3)', () => {
    let noteA: Note;
    let noteB: Note;

    it('the outsider can create a vault (no race)', async () => {
      await call('outsiderCreate', 'createVault', [runningNote(outsider)], outsiderProviders);
    });

    it('two createVault transactions made from the same state both succeed', async () => {
      noteA = runningNote(depositor);
      noteB = runningNote(outsider);
      const [a, b] = await race([
        () => callWithRetry('raceCreateA', 'createVault', [noteA], providers),
        () => callWithRetry('raceCreateB', 'createVault', [noteB], outsiderProviders),
      ]);
      expect(a.status).toBe('fulfilled');
      expect(b.status).toBe('fulfilled');
      if (a.status !== 'fulfilled' || b.status !== 'fulfilled') return;
      record(`race create: blocks ${a.value.public.blockHeight} and ${b.value.public.blockHeight}`);
      await track(a.value, noteA, providers);
      await track(b.value, noteB, outsiderProviders);
    });

    it('claims on two different vaults in the same block both succeed', async () => {
      const payeeBefore = await shieldedBalance(payee, color);
      const [a, b] = await race([
        () => callWithRetry('raceClaimA', 'claim', [nowSeconds()], providers),
        () => callWithRetry('raceClaimB', 'claim', [nowSeconds()], outsiderProviders),
      ]);
      for (const r of [a, b]) if (r.status === 'rejected') record(`race claim: failed: ${String((r.reason as Error).message)}`);
      expect(a.status).toBe('fulfilled');
      expect(b.status).toBe('fulfilled');
      if (a.status !== 'fulfilled' || b.status !== 'fulfilled') return;
      const [ha, hb] = [a.value.public.blockHeight, b.value.public.blockHeight];
      record(`race claim: blocks ${ha} and ${hb} (${ha === hb ? 'same block' : 'different blocks'})`);
      const nextA = a.value.private.result as Note;
      const nextB = b.value.private.result as Note;
      const due = nextA.claimed + nextB.claimed;
      expect(await waitForShieldedBalance(payee, color, payeeBefore + due, { logger })).toEqual(payeeBefore + due);
      noteA = nextA;
      noteB = nextB;
      // The depositor and the payee both have the next note of vault A.
      await track(a.value, noteA, providers, payeeProviders);
      await track(b.value, noteB, outsiderProviders);
    });

    it('a claim and a cancel on the same note: one succeeds, one fails', async () => {
      const payeeBefore = await shieldedBalance(payee, color);
      const depositorBefore = await shieldedBalance(depositor, color);
      const [claim, cancel] = await race([
        () => callWithRetry('raceSpendClaim', 'claim', [nowSeconds()], payeeProviders),
        () => callWithRetry('raceSpendCancel', 'cancel', [nowSeconds()], providers),
      ]);
      for (const [name, r] of [['claim', claim], ['cancel', cancel]] as const) {
        record(`race spend: ${name} ${r.status === 'fulfilled' ? 'succeeded' : `failed: ${String((r.reason as Error).message).slice(0, 300)}`}`);
      }
      expect([claim.status, cancel.status].filter((s) => s === 'fulfilled')).toHaveLength(1);

      // The payee got a payout from the call that succeeded. After a cancel,
      // the depositor also got the refund.
      const payeeAfter = await waitForShieldedBalance(payee, color, (b) => b > payeeBefore, { logger });
      if (cancel.status === 'fulfilled') {
        const depositorAfter = await waitForShieldedBalance(depositor, color, (b) => b > depositorBefore, { logger });
        expect(payeeAfter - payeeBefore + (depositorAfter - depositorBefore)).toEqual(TOTAL - noteA.claimed);
      } else if (claim.status === 'fulfilled') {
        expect(payeeAfter - payeeBefore).toEqual((claim.value.private.result as Note).claimed - noteA.claimed);
      }
    });
  });

  // Phase 4: cancel by either party. Each vault started 10 minutes ago and
  // ends in 50 minutes, so the cancel makes two payouts. The caller pays the
  // fee in DUST, so the token balances change by exactly the payouts.
  describe('cancel by either party (Phase 4)', () => {
    const cancelBy = async (label: string, by: VaultsProviders) => {
      const note = runningNote(depositor);
      // Both parties have the note (Phase 5 delivers it; here the test gives it).
      await track(await call(`${label}:create`, 'createVault', [note]), note, providers, payeeProviders);

      const payeeBefore = await shieldedBalance(payee, color);
      const depositorBefore = await shieldedBalance(depositor, color);
      const now = nowSeconds();
      await call(label, 'cancel', [now], by);
      const due = (TOTAL * (now - note.start)) / (note.end - note.start);
      const refund = TOTAL - due;
      const payeeAfter = await waitForShieldedBalance(payee, color, payeeBefore + due, { logger });
      const depositorAfter = await waitForShieldedBalance(depositor, color, depositorBefore + refund, { logger });
      record(`${label}: now=${now}, payee got ${payeeAfter - payeeBefore} (due ${due}), depositor got ${depositorAfter - depositorBefore} (refund ${refund})`);
      expect(payeeAfter - payeeBefore).toEqual(due);
      expect(depositorAfter - depositorBefore).toEqual(refund);
      expect(due).toBeGreaterThan(0n);
      expect(refund).toBeGreaterThan(0n);
    };

    it('the depositor cancels: both wallets get the correct amounts', async () => {
      await cancelBy('depositorCancel', providers);
    });

    it('the payee cancels: both wallets get the correct amounts', async () => {
      await cancelBy('payeeCancel', payeeProviders);
    });
  });

  // Phase 6 (plan.md 4.5): after payee claims, the depositor follows the vault
  // with only the chain and its first note, and cancels. The payee also finds
  // its current note from the chain before each claim.
  describe('note tracking without messages (Phase 6)', () => {
    type Open = Extract<VaultState, { status: 'open' }>;

    /** The vault with this first note, as wallet `w` finds and follows it from the chain. */
    const follow = async (w: MidnightWalletProvider, p: VaultsProviders, first: Note): Promise<ChainVault> => {
      const v = (await scan(w, p)).find((f) => commitmentHex(f.note) === commitmentHex(first));
      expect(v, 'the scan finds the vault').toBeDefined();
      return v!;
    };

    /** The payee finds its current note from the chain, and claims. */
    const payeeClaims = async (label: string, first: Note) => {
      const v = await follow(payee, payeeProviders, first);
      expect(v.state.status).toBe('open');
      const s = v.state as Open;
      await give(s.note, s.coinIndex, payeeProviders);
      const before = await shieldedBalance(payee, color);
      const res = await call(label, 'claim', [nowSeconds()], payeeProviders);
      const next = res.private.result as Note;
      const paid = next.claimed - s.note.claimed;
      expect(await waitForShieldedBalance(payee, color, before + paid, { logger })).toEqual(before + paid);
      record(`${label}: the payee claimed ${paid} (claimed=${next.claimed})`);
      return { next, res };
    };

    /**
     * The depositor, with its private state deleted, follows the vault from
     * its first note, and cancels. `last` is the result of the last payee
     * claim: the test uses it only to check what the depositor calculated.
     */
    const depositorFollowsAndCancels = async (label: string, first: Note, claims: number, last: { next: Note; res: { public: unknown } }) => {
      await providers.privateStateProvider.forContract(vaultAddress).remove(PRIVATE_STATE_ID);
      expect(await providers.privateStateProvider.forContract(vaultAddress).get(PRIVATE_STATE_ID)).toBeNull();
      const v = await follow(depositor, providers, first);
      record(`${label}: depositor follow: ${show(v)}`);
      expect(v.role).toBe('depositor');
      expect(v.state.status).toBe('open');
      expect(v.state.claims).toBe(claims);
      const s = v.state as Open;
      // The calculated note is the note that the claim of the payee made,
      // its nullifier is not spent, and its coin index is the change coin.
      expect(s.note).toEqual(last.next);
      expect(s.coinIndex).toEqual(await contractCoinMtIndex(config.indexer, last.res.public as TxWithOutputs, last.next.coin, vaultAddress));
      record(`${label}: nullifier of the calculated note ${Buffer.from(nullifierOf(s.note)).toString('hex').slice(0, 16)}… not spent; change coin mt_index=${s.coinIndex}`);

      await give(s.note, s.coinIndex, providers);
      const payeeBefore = await shieldedBalance(payee, color);
      const depositorBefore = await shieldedBalance(depositor, color);
      const now = nowSeconds();
      await call(label, 'cancel', [now]);
      const due = releasedAt(s.note, now) - s.note.claimed;
      const refund = s.note.total - releasedAt(s.note, now);
      const payeeAfter = await waitForShieldedBalance(payee, color, payeeBefore + due, { logger });
      const depositorAfter = await waitForShieldedBalance(depositor, color, depositorBefore + refund, { logger });
      record(`${label}: now=${now}, payee got ${payeeAfter - payeeBefore} (due ${due}), depositor got ${depositorAfter - depositorBefore} (refund ${refund})`);
      expect(payeeAfter - payeeBefore).toEqual(due);
      expect(depositorAfter - depositorBefore).toEqual(refund);
      // The vault is closed for both parties.
      const closed = await follow(depositor, providers, first);
      expect(closed.state.status).toBe('cancelled');
      expect((await follow(payee, payeeProviders, first)).state.status).toBe('cancelled');
      // The history: one create, the claims (their sum is the claimed amount of
      // the last note), and the cancel with the payouts that the wallets got.
      const h = closed.state.history;
      record(`${label}: history ${h.map((e) => `${e.kind}@${e.height}(${e.toPayee}/${e.toDepositor})`).join(' ')}`);
      expect(h.map((e) => e.kind)).toEqual(['create', ...Array<string>(claims).fill('claim'), 'cancel']);
      expect(h.filter((e) => e.kind === 'claim').reduce((a, e) => a + e.toPayee, 0n)).toEqual(s.note.claimed);
      expect(h.at(-1)).toMatchObject({ toPayee: due, toDepositor: refund });
      expect(h.every((e, i) => i === 0 || e.height >= h[i - 1]!.height)).toBe(true);
      expect(h.every((e) => typeof e.timeMs === 'number' && e.timeMs > 0)).toBe(true);
    };

    it('the payee claims; the depositor calculates the new note, finds its nullifier state and mt_index, and cancels', async () => {
      const first = runningNote(depositor);
      await call('track1:create', 'createVault', [first]);
      const last = await payeeClaims('track1:claim', first);
      await depositorFollowsAndCancels('track1:cancel', first, 1, last);
    });

    it('the depositor cancels after two payee claims, with no communication', async () => {
      const first = runningNote(depositor);
      await call('track2:create', 'createVault', [first]);
      await payeeClaims('track2:claim1', first);
      const last = await payeeClaims('track2:claim2', first);
      await depositorFollowsAndCancels('track2:cancel', first, 2, last);
    });
  });
});
