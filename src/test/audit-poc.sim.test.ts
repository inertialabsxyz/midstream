// Audit proof-of-concept tests (docs/AUDIT.md). In memory, no Docker:
//
//   npx vitest run src/test/audit-poc.sim.test.ts
//
// Each test shows one finding. A test PASSES when the fault is present.

import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  Contract,
  type Note,
  PrivateVaultsContract,
  createPrivateVaultsPrivateState,
  createVaultsPrivateState,
  encryptionKeysFromSeed,
  ledger,
  privateVaultsLedger,
  privateVaultsWitnesses,
  scanInbox,
  sealNote,
  witnesses,
} from '../../contracts';
import { simCoin } from './coins.js';
import { Sim, expectRejects, paidByAddress, shieldedPaidByRecipient } from './sim.js';

const bytes32 = () => new Uint8Array(randomBytes(32));
const hex = (u: Uint8Array) => Buffer.from(u).toString('hex');

const T0 = 1_800_000_000n;
const START = T0 + 100n;
const END = START + 1000n;
const TOTAL = 1000n;

const deployPrivate = () =>
  Sim.deploy({
    contract: new PrivateVaultsContract(privateVaultsWitnesses),
    ledger: privateVaultsLedger,
    privateState: createPrivateVaultsPrivateState(),
  });
type PSim = Awaited<ReturnType<typeof deployPrivate>>;

const payeeKeys = encryptionKeysFromSeed(bytes32());
const depositorKeys = encryptionKeysFromSeed(bytes32());
const PAYEE = { coinKey: { bytes: bytes32() }, encKey: payeeKeys.publicKey };
const DEPOSITOR = { coinKey: { bytes: bytes32() }, encKey: depositorKeys.publicKey };
const COLOR = bytes32();

const note = (over: Partial<Note> = {}): Note => ({
  coin: simCoin(over.total ?? TOTAL, COLOR),
  total: TOTAL,
  claimed: 0n,
  start: START,
  end: END,
  payee: PAYEE,
  depositor: DEPOSITOR,
  rho: bytes32(),
  salt: bytes32(),
  ...over,
});

const create = (sim: PSim, n: Note) => sim.at(T0).call('createVault', n, sealNote(n, sim.address));

// LP-01 is fixed (commit 54bd03a). These are now regression tests: they pass
// when the attack is REJECTED.
describe('AUDIT-01 (fixed): a cancel with an old `now` cannot take what is due to the payee', () => {
  const BLOCK = START + 900n; // 900 of 1000 is due to the payee

  const privateVault = async () => {
    const sim = await deployPrivate();
    const n = note();
    await create(sim, n);
    sim.privateState = createPrivateVaultsPrivateState(n, 0n);
    return sim.as(hex(DEPOSITOR.coinKey.bytes)).at(BLOCK);
  };

  const nightVault = async () => {
    const payee = { bytes: bytes32() };
    const refund = { bytes: bytes32() };
    const sim = await Sim.deploy({ contract: new Contract(witnesses), ledger, privateState: createVaultsPrivateState(bytes32()) });
    const id = (await sim.at(T0).call('createVault', payee, refund, TOTAL, START, END)).result;
    return { sim: sim.at(BLOCK), id, payee, refund };
  };

  it('private vault: the attack with now = start is rejected', async () => {
    const sim = await privateVault();
    await expectRejects(() => sim.call('cancel', START), 'The time is too old');
  });

  it('private vault: now = block - 600 is rejected, now = block - 599 is accepted and pays the payee 301', async () => {
    let sim = await privateVault();
    await expectRejects(() => sim.call('cancel', BLOCK - 600n), 'The time is too old');
    sim = await privateVault();
    const out = await sim.call('cancel', BLOCK - 599n);
    expect(shieldedPaidByRecipient(out.zswap)).toEqual({
      [hex(PAYEE.coinKey.bytes)]: 301n,
      [hex(DEPOSITOR.coinKey.bytes)]: 699n,
    });
  });

  it('NIGHT vault: the attack with now = start is rejected', async () => {
    const { sim, id } = await nightVault();
    await expectRejects(() => sim.call('cancel', id, START), 'The time is too old');
  });

  it('NIGHT vault: now = block - 600 is rejected, now = block - 599 is accepted', async () => {
    let v = await nightVault();
    await expectRejects(() => v.sim.call('cancel', v.id, BLOCK - 600n), 'The time is too old');
    v = await nightVault();
    const out = await v.sim.call('cancel', v.id, BLOCK - 599n);
    expect(paidByAddress(out.effects)).toEqual({ [hex(v.payee.bytes)]: 301n, [hex(v.refund.bytes)]: 699n });
  });
});

// LP-02 is fixed: the nullifier is bound to the note commitment. This is now
// a regression test: it passes when the attack does NOT lock the vault.
describe('AUDIT-02 (fixed): a note with the same rho and salt cannot lock a vault', () => {
  it('the payee spends a 1-unit vault with the rho and salt of vault A, and A can still be claimed', async () => {
    const sim = await deployPrivate();
    const a = note();
    await create(sim, a);
    // The payee of A knows the opening of A. It makes B for itself, with A's rho and salt.
    const self = { coinKey: { bytes: bytes32() }, encKey: payeeKeys.publicKey };
    const b = note({ total: 1n, coin: simCoin(1n, COLOR), payee: self, depositor: self, rho: a.rho, salt: a.salt });
    await create(sim, b);
    sim.privateState = createPrivateVaultsPrivateState(b, 1n);
    await sim.at(START).call('cancel', START);
    // A is not locked: the payee gets all of it at the end.
    sim.privateState = createPrivateVaultsPrivateState(a, 0n);
    const out = await sim.at(END).call('claim', END);
    expect(shieldedPaidByRecipient(out.zswap)).toEqual({ [hex(PAYEE.coinKey.bytes)]: TOTAL });
  });

  it('the same attack on a later note (after a claim) also fails', async () => {
    const sim = await deployPrivate();
    const a = note();
    await create(sim, a);
    sim.privateState = createPrivateVaultsPrivateState(a, 0n);
    const a2 = (await sim.at(START + 100n).call('claim', START + 100n)).result;
    const self = { coinKey: { bytes: bytes32() }, encKey: payeeKeys.publicKey };
    const b = note({ total: 1n, coin: simCoin(1n, COLOR), payee: self, depositor: self, rho: a2.rho, salt: a2.salt });
    await create(sim, b);
    sim.privateState = createPrivateVaultsPrivateState(b, 1n);
    await sim.at(START + 200n).call('cancel', START + 200n);
    // The depositor can still cancel A2: 100 more is due to the payee, 800 is refunded.
    sim.privateState = createPrivateVaultsPrivateState(a2, 0n);
    const out = await sim.at(START + 200n).call('cancel', START + 200n);
    expect(shieldedPaidByRecipient(out.zswap)).toEqual({
      [hex(PAYEE.coinKey.bytes)]: 100n,
      [hex(DEPOSITOR.coinKey.bytes)]: 800n,
    });
  });
});

describe('AUDIT-03: the scan says "payee" for a vault that pays a different coin key', () => {
  it('a vault with the payee encryption key and the depositor coin key is found as a payee vault', async () => {
    const sim = await deployPrivate();
    const spoof = note({ payee: { coinKey: DEPOSITOR.coinKey, encKey: PAYEE.encKey } });
    const { ledger: l } = await create(sim, spoof);
    const found = scanInbox(l, payeeKeys, sim.address);
    expect(found).toHaveLength(1);
    expect(found[0]!.role).toBe('payee');
    // A claim by the "payee" pays the depositor.
    sim.privateState = createPrivateVaultsPrivateState(found[0]!.note, 0n);
    const out = await sim.at(END).call('claim', END);
    expect(shieldedPaidByRecipient(out.zswap)).toEqual({ [hex(DEPOSITOR.coinKey.bytes)]: TOTAL });
  });

  it('the scan also accepts any token color (for example, a token that anyone can mint)', async () => {
    const sim = await deployPrivate();
    const worthless = note({ coin: simCoin(TOTAL, bytes32()) });
    const { ledger: l } = await create(sim, worthless);
    expect(scanInbox(l, payeeKeys, sim.address)).toHaveLength(1);
  });
});

describe('AUDIT-04: encryptionKeysFromSeed with a text that is not hex', () => {
  it('two different mnemonics give the same X25519 key pair (the key of an empty seed)', () => {
    const a = encryptionKeysFromSeed('zoo zone zero youth young you yellow year yard wrong write wrist');
    const b = encryptionKeysFromSeed('wolf wine wing winner window wild wide width wife whip west weird');
    expect(a.secretKey).toEqual(b.secretKey);
    expect(a.secretKey).toEqual(encryptionKeysFromSeed(new Uint8Array(0)).secretKey);
  });

  it('a mnemonic that starts with hex letters gives a 1-byte seed (256 possible keys)', () => {
    const a = encryptionKeysFromSeed('abandon ability able about above absent absorb abstract absurd abuse access accident');
    expect(a.secretKey).toEqual(encryptionKeysFromSeed(Uint8Array.of(0xab)).secretKey);
  });
});
