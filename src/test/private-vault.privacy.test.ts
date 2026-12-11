// Privacy proof for the private timed vault (Phase 7, devnet).
//
// Model: midnight-examples/examples/shielded-chips/src/test/privacy.test.ts
// (commit 6d2a0e2). This test runs one full flow on a new vault contract:
// create, payee claim, payee claim, depositor cancel. The payee and the
// depositor find their current note from the chain only (Phases 5 and 6).
// The test records each value that must not be public, and then searches all
// public data of the vault for it:
//
// - the public ledger state of the contract: the decoded ledger (walker of
//   src/test/privacy.ts) and the serialized contract state;
// - for each transaction of the contract: the public transcript and the
//   effects of each call, and the complete serialized transaction.
//
// A number is searched as its little-endian bytes without trailing zeros (the
// form of the ledger cells) and as its big-endian bytes without leading
// zeros. The amounts are random and large (at least 5 bytes), so that a match
// by chance is improbable. Control tests show that the same search finds
// values that are public on purpose.

import { randomBytes } from 'node:crypto';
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
  CompiledPrivateVaultsContract,
  DEMO_TOKEN_DOMAIN,
  type Note,
  createPrivateVaultsPrivateState,
  demoTokenZkConfigPath,
  encryptionKeysFromSeed,
  type EncryptionKeys,
  nullifierOf,
  privateVaultsLedger,
  privateVaultsPureCircuits,
  privateVaultsZkConfigPath,
  random32,
  releasedAt,
  sealNote,
} from '../../contracts';
import { type ChainVault, type VaultCall, findVaultsOnChain, vaultCalls } from '../private-vault-scan.js';
import { collectPublicBytes } from './privacy.js';
import { TEST_WALLETS } from './wallets.js';
import {
  encryptionKeys,
  freshCoin,
  mintNonce,
  recipientOf,
  shieldedBalance,
  tokenColor,
  waitForShieldedBalance,
  type TokenColor,
} from './coins.js';

// @ts-expect-error WebSocket global assignment for apollo
globalThis.WebSocket = WebSocket;

const logger = pino({ level: process.env['LOG_LEVEL'] ?? 'info', transport: { target: 'pino-pretty' } });
const record = (msg: string) => console.log(`RESULT ${msg}`);

const PRIVATE_STATE_ID = 'privateVaultPrivacy';
const nowSeconds = () => BigInt(Math.floor(Date.now() / 1000)) - 30n;
const hex = (u: Uint8Array) => Buffer.from(u).toString('hex');

/** A random amount from 2^41 to 2^42 - 1: 6 bytes, so that a match by chance is improbable. */
const TOTAL = (1n << 41n) + BigInt('0x' + randomBytes(5).toString('hex'));
const MINTED = 1n << 44n;

/** The two byte forms of a number that the search uses (see the file comment). */
const numberForms = (n: bigint): Uint8Array[] => {
  if (n <= 0n) throw new Error('Only positive numbers are searched');
  const le: number[] = [];
  for (let x = n; x > 0n; x >>= 8n) le.push(Number(x & 0xffn));
  return [Uint8Array.from(le), Uint8Array.from([...le].reverse())];
};

/** One place of public data: a label, and its bytes. */
type Found = { label: string; bytes: Uint8Array };

/**
 * All byte strings in a plain object: Uint8Array values, hex strings, and
 * numbers (in the two forms of numberForms).
 */
const collectAll = (v: unknown, label: string, out: Found[] = [], seen = new Set<object>()): Found[] => {
  if (v instanceof Uint8Array) out.push({ label, bytes: v });
  else if (typeof v === 'string') {
    if (/^([0-9a-f]{2})+$/i.test(v)) out.push({ label, bytes: Buffer.from(v, 'hex') });
  } else if (typeof v === 'bigint' || typeof v === 'number') {
    if (BigInt(v) > 0n) for (const b of numberForms(BigInt(v))) out.push({ label, bytes: b });
  } else if (v !== null && typeof v === 'object' && !seen.has(v)) {
    seen.add(v);
    if (v instanceof Map) [...v].forEach(([k, x], i) => (collectAll(k, `${label}[${i}].key`, out, seen), collectAll(x, `${label}[${i}].value`, out, seen)));
    else if (v instanceof Set || Array.isArray(v)) [...v].forEach((x, i) => collectAll(x, `${label}[${i}]`, out, seen));
    else for (const k of Object.keys(v)) collectAll((v as Record<string, unknown>)[k], label ? `${label}.${k}` : k, out, seen);
  }
  return out;
};

/** The public transcripts and effects of each call in a decoded transaction. */
const transcriptsOf = (c: VaultCall): Found[] => {
  type Action = { entryPoint?: string; guaranteedTranscript?: { program: unknown; effects: unknown }; fallibleTranscript?: { program: unknown; effects: unknown } };
  const out: Found[] = [];
  const intents = (c.tx as { intents?: Map<number, { actions: Action[] }> }).intents;
  for (const [segment, intent] of intents ?? []) {
    for (const a of intent.actions) {
      if (a.entryPoint === undefined) continue;
      for (const [name, t] of [['guaranteed', a.guaranteedTranscript], ['fallible', a.fallibleTranscript]] as const) {
        if (t === undefined) continue;
        const at = `${c.entryPoint}@${c.height}.intent${segment}.${name}`;
        collectAll(t.program, `${at}.program`, out);
        collectAll(t.effects, `${at}.effects`, out);
      }
    }
  }
  return out;
};

/** Returns the labels of the places whose bytes contain `value`. */
const findIn = (pool: Found[], value: Uint8Array): string[] => {
  const target = hex(value);
  return pool.filter((p) => hex(p.bytes).includes(target)).map((p) => p.label);
};

describe('private vault privacy proof (Phase 7, devnet)', () => {
  const config = getConfig();
  if (config.networkId !== 'undeployed') throw new Error('private-vault.privacy.test.ts is for the local network only');
  const envConfig: EnvironmentConfiguration = { walletNetworkId: config.networkId, ...config };

  let depositor: MidnightWalletProvider;
  let payee: MidnightWalletProvider;
  let providers: VaultsProviders;
  let payeeProviders: VaultsProviders;
  let vaultAddress: ContractAddress;
  let color: TokenColor;
  const keys = new Map<MidnightWalletProvider, EncryptionKeys>();

  /** The values that must not be public, by name. A number has two forms. */
  const secrets = new Map<string, Uint8Array[]>();
  const secret = (name: string, value: Uint8Array | bigint) =>
    secrets.set(name, typeof value === 'bigint' ? numberForms(value) : [value]);
  /** Each note of the vault, in sequence. */
  const notes: Note[] = [];
  /** The `now` of each claim and cancel: public on purpose (4.6). */
  const times: bigint[] = [];

  const open = async (seed: string) => {
    const w = await buildWallet(logger, envConfig, { kind: 'seed', value: seed });
    await w.start(false);
    await syncWallet(logger, w.wallet, 600_000);
    return w;
  };
  const party = (w: MidnightWalletProvider) => ({ coinKey: recipientOf(w), encKey: keys.get(w)!.publicKey });

  /** Calls the vault, and records the nonce of each coin that the call makes. */
  const call = async (label: string, circuitId: 'createVault' | 'claim' | 'cancel', args: unknown[], by: VaultsProviders) => {
    const res = await submitCallTx(by, {
      compiledContract: CompiledPrivateVaultsContract,
      contractAddress: vaultAddress,
      privateStateId: PRIVATE_STATE_ID,
      circuitId,
      args,
      additionalCoinEncPublicKeyMappings: encryptionKeys(payee, depositor),
    } as unknown as Parameters<typeof submitCallTx>[1]);
    expect(res.public.status).toEqual(SucceedEntirely);
    record(`${label}: tx ${res.public.txId} block ${res.public.blockHeight}`);
    const outputs = (res.private as unknown as { nextZswapLocalState: { outputs: { coinInfo: { nonce: Uint8Array; value: bigint } }[] } })
      .nextZswapLocalState.outputs;
    outputs.forEach((o, i) => {
      secret(`${label} output ${i} coin nonce`, o.coinInfo.nonce);
      secret(`${label} output ${i} coin value`, o.coinInfo.value);
    });
    return res;
  };

  /** The current note of the vault, as wallet `w` finds it from the chain only. */
  const current = async (w: MidnightWalletProvider, p: VaultsProviders) => {
    const found = (await findVaultsOnChain(p.publicDataProvider, config.indexerWS, vaultAddress, {
      keys: keys.get(w)!,
      coinKey: recipientOf(w).bytes,
      acceptedColors: [color.bytes],
    })) as ChainVault[];
    expect(found).toHaveLength(1);
    const s = found[0]!.state;
    if (s.status !== 'open') throw new Error(`The vault is ${s.status}`);
    await p.privateStateProvider.forContract(vaultAddress).set(PRIVATE_STATE_ID, createPrivateVaultsPrivateState(s.note, s.coinIndex));
    return s.note;
  };

  /** The public data of the vault: the contract state and all its transactions. */
  const publicData = async () => {
    const read = await providers.publicDataProvider.queryContractState(vaultAddress);
    expect(read).not.toBeNull();
    const state = read!.contractState.deserialize({ v9: ContractState });
    const ledger = privateVaultsLedger(state.data);
    const ledgerPool: Found[] = [
      ...collectPublicBytes(ledger, 'ledger'),
      { label: 'serialized contract state', bytes: state.serialize() },
    ];
    const calls = await vaultCalls(config.indexerWS, vaultAddress);
    const transcriptPool = calls.flatMap(transcriptsOf);
    const rawPool = calls.map((c) => ({ label: `raw ${c.entryPoint}@${c.height}`, bytes: c.raw }));
    return { ledger, ledgerPool, transcriptPool, rawPool, calls };
  };

  beforeAll(async () => {
    depositor = await open(TEST_WALLETS.depositor);
    payee = await open(TEST_WALLETS.payee);
    keys.set(depositor, encryptionKeysFromSeed(TEST_WALLETS.depositor));
    keys.set(payee, encryptionKeysFromSeed(TEST_WALLETS.payee));
    providers = buildProviders(depositor, privateVaultsZkConfigPath, config, ephemeralStore());
    payeeProviders = buildProviders(payee, privateVaultsZkConfigPath, config, ephemeralStore());
  });

  afterAll(async () => {
    await depositor?.stop();
    await payee?.stop();
  });

  it('runs the flow: create, claim, claim, cancel (each party with only the chain)', async () => {
    const tokenProviders = buildProviders(depositor, demoTokenZkConfigPath, config, ephemeralStore());
    const token = await deployContract(tokenProviders, { compiledContract: CompiledDemoTokenContract } as unknown as Parameters<typeof deployContract>[1]);
    color = tokenColor(DEMO_TOKEN_DOMAIN, token.deployTxData.public.contractAddress);
    const before = await shieldedBalance(depositor, color);
    await submitCallTx(tokenProviders, {
      compiledContract: CompiledDemoTokenContract,
      contractAddress: token.deployTxData.public.contractAddress,
      circuitId: 'mint',
      args: [recipientOf(depositor), MINTED, mintNonce()],
      additionalCoinEncPublicKeyMappings: encryptionKeys(depositor),
    } as unknown as Parameters<typeof submitCallTx>[1]);
    await waitForShieldedBalance(depositor, color, before + MINTED, { logger });

    const deployed = await deployContract(providers, {
      compiledContract: CompiledPrivateVaultsContract,
      privateStateId: PRIVATE_STATE_ID,
      initialPrivateState: createPrivateVaultsPrivateState(),
    } as unknown as Parameters<typeof deployContract>[1]);
    vaultAddress = deployed.deployTxData.public.contractAddress;
    await payeeProviders.privateStateProvider.forContract(vaultAddress).set(PRIVATE_STATE_ID, createPrivateVaultsPrivateState());
    record(`vault ${vaultAddress}, total ${TOTAL}`);

    // Odd offsets, so that start and end are not near a time of a call.
    const start = nowSeconds() - 617n;
    const first: Note = {
      coin: freshCoin(color, TOTAL),
      total: TOTAL,
      claimed: 0n,
      start,
      end: start + 3907n,
      payee: party(payee),
      depositor: party(depositor),
      rho: random32(),
      salt: random32(),
    };
    await call('create', 'createVault', [first, sealNote(first, vaultAddress)], providers);

    for (const label of ['claim1', 'claim2']) {
      const note = await current(payee, payeeProviders);
      notes.push(note);
      const now = nowSeconds();
      times.push(now);
      await call(label, 'claim', [now], payeeProviders);
    }
    const last = await current(depositor, providers);
    notes.push(last);
    const now = nowSeconds();
    times.push(now);
    await call('cancel', 'cancel', [now], providers);
    record(`claimed after the claims: ${notes.map((n) => n.claimed).join(', ')}; cancel due ${releasedAt(last, now) - last.claimed}`);

    // The values that must not be public (plan.md Phase 7).
    for (const [who, w] of [['payee', payee], ['depositor', depositor]] as const) {
      secret(`${who} coin public key`, party(w).coinKey.bytes);
      secret(`${who} encryption public key`, keys.get(w)!.publicKey);
    }
    secret('rho', first.rho);
    notes.forEach((n, i) => {
      secret(`salt of note ${i}`, n.salt);
      secret(`coin nonce of note ${i}`, n.coin.nonce);
      if (n.claimed > 0n) secret(`claimed of note ${i}`, n.claimed);
      secret(`coin value of note ${i}`, n.coin.value);
    });
    secret('total', TOTAL);
    secret('start', first.start);
    secret('end', first.end);
    expect(notes[0]).toEqual(first);
    expect(notes.map((n) => n.claimed).filter((c) => c > 0n)).toHaveLength(2);
    record(`secrets: ${[...secrets.keys()].join('; ')}`);
  });

  it('no secret is in the public ledger state of the contract', async () => {
    const { ledgerPool, ledger } = await publicData();
    expect(ledger.nullifiers.size()).toBe(3n);
    const leaks = [...secrets].flatMap(([name, forms]) => forms.flatMap((f) => findIn(ledgerPool, f).map((at) => `${name} at ${at}`)));
    record(`ledger: searched ${secrets.size} secrets in ${ledgerPool.length} byte strings (${ledgerPool.reduce((a, p) => a + p.bytes.length, 0)} bytes)`);
    expect(leaks).toEqual([]);
  });

  it('no secret is in the public transcript or the effects of any transaction, or in the serialized transactions', async () => {
    const { transcriptPool, rawPool, calls } = await publicData();
    expect(calls.map((c) => c.entryPoint)).toEqual(['createVault', 'claim', 'claim', 'cancel']);
    for (const [name, pool] of [['transcripts and effects', transcriptPool], ['serialized transactions', rawPool]] as const) {
      const leaks = [...secrets].flatMap(([s, forms]) => forms.flatMap((f) => findIn(pool, f).map((at) => `${s} at ${at}`)));
      record(`${name}: searched ${secrets.size} secrets in ${pool.length} byte strings (${pool.reduce((a, p) => a + p.bytes.length, 0)} bytes)`);
      expect(leaks, name).toEqual([]);
    }
  });

  it('control: the same search finds the values that are public on purpose', async () => {
    const { ledgerPool, transcriptPool, rawPool, calls } = await publicData();
    // The first note commitment is the inbox key, and its sealed note is the value.
    const commitment = privateVaultsPureCircuits.noteCommitment(notes[0]!);
    expect(findIn(ledgerPool, commitment).length).toBeGreaterThan(0);
    // The nullifier of each spent note is in the ledger and in the transcript of its call.
    for (const n of notes) {
      expect(findIn(ledgerPool, nullifierOf(n)).length).toBeGreaterThan(0);
      expect(findIn(transcriptPool, nullifierOf(n)).length).toBeGreaterThan(0);
    }
    // The `now` of each claim and cancel, as a number, in the transcript and in the raw transaction.
    calls.slice(1).forEach((c, i) => {
      const [le] = numberForms(times[i]!);
      expect(findIn(transcriptPool, le!).some((at) => at.startsWith(`${c.entryPoint}@${c.height}`)), `now of ${c.entryPoint}@${c.height}`).toBe(true);
      expect(findIn(rawPool, le!), `now in raw ${c.entryPoint}@${c.height}`).toContain(`raw ${c.entryPoint}@${c.height}`);
    });
    // A secret value that the test puts in the pool is found (the search itself works).
    const planted = random32();
    expect(findIn([...ledgerPool, { label: 'planted', bytes: Buffer.concat([randomBytes(9), planted, randomBytes(9)]) }], planted)).toEqual(['planted']);
    record(`control: commitment, ${notes.length} nullifiers and ${times.length} times found`);
  });
});
