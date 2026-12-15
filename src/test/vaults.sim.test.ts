// In-memory tests for the timed vault contract. They do not use a network or
// proofs, and they complete in a few seconds:
//
//   make test-sim
//
// The devnet suite (vaults.test.ts) does the full flow with real proofs.

import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { Contract, ledger, pureCircuits } from '../../contracts';
import { createVaultsPrivateState, encryptionKeysFromSeed, vaultsSecretKeyFrom, witnesses } from '../../contracts';
import { ephemeralStore } from '../providers.js';
import { validatePassword } from '@midnight-ntwrk/midnight-js-utils';
import { Sim, expectRejects, paidByAddress, unshieldedReceived } from './sim.js';

const bytes32 = () => new Uint8Array(randomBytes(32));
const userAddress = () => ({ bytes: bytes32() });
const hex = (a: { bytes: Uint8Array }) => Buffer.from(a.bytes).toString('hex');

const DEPOSITOR_SK = bytes32();
const PAYEE = userAddress();
const REFUND = userAddress();

// The release period: 1000 seconds, so 1 second releases 0.1% of the total.
// The total is the minimum (1 NIGHT = 10^6 STAR), so 1 second releases 1000
// STAR. `star(n)` is the amount that n seconds release.
const T0 = 1_800_000_000n;
const START = T0 + 100n;
const END = START + 1000n;
const TOTAL = 1_000_000n;
const star = (seconds: bigint) => seconds * 1000n;
const MAX_DELAY = pureCircuits.maxNowDelay();

const deploy = (w = witnesses) =>
  Sim.deploy({ contract: new Contract(w), ledger, privateState: createVaultsPrivateState(DEPOSITOR_SK) });

type VaultSim = Awaited<ReturnType<typeof deploy>>;

/** Creates a vault at time T0 and gives its id. */
const createVault = async (sim: VaultSim, total = TOTAL, start = START, end = END) =>
  (await sim.at(T0).call('createVault', PAYEE, REFUND, total, start, end)).result;

/** Runs a circuit at block time t, with `now` equal to t. */
const claimAt = (sim: VaultSim, id: bigint, t: bigint) => sim.at(t).call('claim', id, t);
const cancelAt = (sim: VaultSim, id: bigint, t: bigint) => sim.at(t).call('cancel', id, t);

describe('timed vault (in memory)', () => {
  describe('createVault', () => {
    it('takes the NIGHT and records the vault', async () => {
      const sim = await deploy();
      const out = await sim.at(T0).call('createVault', PAYEE, REFUND, TOTAL, START, END);

      expect(out.result).toBe(0n);
      expect(unshieldedReceived(out.effects)).toBe(TOTAL);
      const v = out.ledger.vaults.lookup(0n);
      expect(v.payee.bytes).toEqual(PAYEE.bytes);
      expect(v.refundTo.bytes).toEqual(REFUND.bytes);
      expect(v.total).toBe(TOTAL);
      expect(v.claimed).toBe(0n);
      expect(v.start).toBe(START);
      expect(v.end).toBe(END);
      expect(out.ledger.nextVaultId).toBe(1n);
    });

    it('gives each vault a new id', async () => {
      const sim = await deploy();
      expect(await createVault(sim)).toBe(0n);
      expect(await createVault(sim)).toBe(1n);
      expect(sim.ledger().vaults.size()).toBe(2n);
    });

    it('stores a hash of the depositor key, not the key, and a different hash for each vault', async () => {
      const sim = await deploy();
      await createVault(sim);
      await createVault(sim);
      const d0 = sim.ledger().vaults.lookup(0n).depositor;
      const d1 = sim.ledger().vaults.lookup(1n).depositor;
      expect(d0).toEqual(pureCircuits.depositorKey(0n, DEPOSITOR_SK));
      expect(d0).not.toEqual(DEPOSITOR_SK);
      expect(d0).not.toEqual(d1);
    });

    it('rejects an amount below minVaultTotal(), and accepts the minimum', async () => {
      expect(pureCircuits.minVaultTotal()).toBe(TOTAL);
      const sim = await deploy();
      await expectRejects(() => createVault(sim, 0n), 'The amount must be 1 NIGHT or more');
      await expectRejects(() => createVault(sim, TOTAL - 1n), 'The amount must be 1 NIGHT or more');
      expect(await createVault(sim, TOTAL)).toBe(0n);
    });

    it('rejects an end time more than maxVaultLength() after the block time, and accepts that end time', async () => {
      const MAX_LENGTH = pureCircuits.maxVaultLength();
      expect(MAX_LENGTH).toBe(10n * 365n * 24n * 3600n);
      const sim = await deploy();
      await expectRejects(() => createVault(sim, TOTAL, START, T0 + MAX_LENGTH + 1n), 'The end time is too far in the future');
      expect(await createVault(sim, TOTAL, START, T0 + MAX_LENGTH)).toBe(0n);
    });

    it('rejects an end time in milliseconds', async () => {
      const sim = await deploy();
      await expectRejects(() => createVault(sim, TOTAL, START, END * 1000n), 'The end time is too far in the future');
    });

    it('accepts a start time in the past', async () => {
      const sim = await deploy();
      const id = await createVault(sim, TOTAL, T0 - 500n, T0 + 500n);
      expect((await claimAt(sim, id, T0)).result).toBe(TOTAL / 2n);
    });

    it('rejects an end time that is not after the start time', async () => {
      const sim = await deploy();
      await expectRejects(() => createVault(sim, TOTAL, START, START), 'The end time must be after the start time');
      await expectRejects(() => createVault(sim, TOTAL, END, START), 'The end time must be after the start time');
    });
  });

  describe('claim', () => {
    it('pays nothing before the start time', async () => {
      const sim = await deploy();
      const id = await createVault(sim);
      await expectRejects(() => claimAt(sim, id, START), 'Nothing is due');
    });

    it('pays the linear amount to the payee', async () => {
      const sim = await deploy();
      const id = await createVault(sim);
      const out = await claimAt(sim, id, START + 250n);

      expect(out.result).toBe(star(250n));
      expect(paidByAddress(out.effects)).toEqual({ [hex(PAYEE)]: star(250n) });
      expect(out.ledger.vaults.lookup(id).claimed).toBe(star(250n));
    });

    it('pays only the new amount on a second claim', async () => {
      const sim = await deploy();
      const id = await createVault(sim);
      await claimAt(sim, id, START + 250n);
      const out = await claimAt(sim, id, START + 600n);

      expect(out.result).toBe(star(350n));
      expect(out.ledger.vaults.lookup(id).claimed).toBe(star(600n));
    });

    it('rejects a second claim when nothing more is due', async () => {
      const sim = await deploy();
      const id = await createVault(sim);
      await claimAt(sim, id, START + 250n);
      await expectRejects(() => claimAt(sim, id, START + 250n), 'Nothing is due');
    });

    it('pays the remainder at the end time and deletes the vault', async () => {
      const sim = await deploy();
      const id = await createVault(sim);
      await claimAt(sim, id, START + 250n);
      const out = await claimAt(sim, id, END + 5000n);

      expect(out.result).toBe(star(750n));
      expect(out.ledger.vaults.member(id)).toBe(false);
    });

    it('rounds down, and pays all of the total at the end', async () => {
      const sim = await deploy();
      const id = await createVault(sim, TOTAL, START, START + 3n);
      expect((await claimAt(sim, id, START + 1n)).result).toBe(333_333n); // 10^6 * 1/3 = 333333.33
      expect((await claimAt(sim, id, START + 2n)).result).toBe(333_333n); // 10^6 * 2/3 = 666666.67, minus 333333
      expect((await claimAt(sim, id, START + 3n)).result).toBe(333_334n); // 10^6, minus 666666
    });

    it('lets any user start a claim, and still pays only the payee', async () => {
      const sim = await deploy();
      const id = await createVault(sim);
      sim.privateState = createVaultsPrivateState(bytes32());
      const out = await claimAt(sim, id, START + 500n);
      expect(paidByAddress(out.effects)).toEqual({ [hex(PAYEE)]: star(500n) });
    });

    it('rejects a time after the block time', async () => {
      const sim = await deploy();
      const id = await createVault(sim);
      await expectRejects(() => sim.at(START + 100n).call('claim', id, START + 900n), 'The time is in the future');
    });

    it('rejects a time that is maxNowDelay() or more before the block time, and accepts one second less', async () => {
      expect(MAX_DELAY).toBe(600n);
      const sim = await deploy();
      const id = await createVault(sim);
      const block = START + 900n;
      await expectRejects(() => sim.at(block).call('claim', id, block - MAX_DELAY), 'The time is too old');
      const out = await sim.at(block).call('claim', id, block - MAX_DELAY + 1n);
      expect(paidByAddress(out.effects)).toEqual({ [hex(PAYEE)]: star(301n) });
    });

    it('rejects a vault that does not exist', async () => {
      const sim = await deploy();
      await expectRejects(() => claimAt(sim, 7n, START + 500n), 'No such vault');
    });

    it('rejects a divide witness that gives an incorrect result', async () => {
      const lying: typeof witnesses = {
        ...witnesses,
        divide: (ctx, n, d) => {
          const [ps, [q, r]] = witnesses.divide(ctx, n, d);
          return [ps, [q + 100n, r]];
        },
      };
      const sim = await deploy(lying);
      const id = await createVault(sim);
      await expectRejects(() => claimAt(sim, id, START + 250n), 'Incorrect division');
    });
  });

  describe('cancel', () => {
    it('before the start time, refunds all of it to the depositor', async () => {
      const sim = await deploy();
      const id = await createVault(sim);
      const out = await cancelAt(sim, id, T0 + 10n);

      expect(paidByAddress(out.effects)).toEqual({ [hex(REFUND)]: TOTAL });
      expect(out.ledger.vaults.member(id)).toBe(false);
    });

    it('during the period, pays the payee what is due and refunds the remainder', async () => {
      const sim = await deploy();
      const id = await createVault(sim);
      const out = await cancelAt(sim, id, START + 400n);

      expect(paidByAddress(out.effects)).toEqual({ [hex(PAYEE)]: star(400n), [hex(REFUND)]: star(600n) });
      expect(out.ledger.vaults.member(id)).toBe(false);
    });

    it('after a claim, pays the payee only the new amount', async () => {
      const sim = await deploy();
      const id = await createVault(sim);
      await claimAt(sim, id, START + 250n);
      const out = await cancelAt(sim, id, START + 400n);

      expect(paidByAddress(out.effects)).toEqual({ [hex(PAYEE)]: star(150n), [hex(REFUND)]: star(600n) });
    });

    it('after the end time, pays all that remains to the payee', async () => {
      const sim = await deploy();
      const id = await createVault(sim);
      await claimAt(sim, id, START + 250n);
      const out = await cancelAt(sim, id, END + 1n);
      expect(paidByAddress(out.effects)).toEqual({ [hex(PAYEE)]: star(750n) });
    });

    it('rejects a caller that does not have the depositor key', async () => {
      const sim = await deploy();
      const id = await createVault(sim);
      sim.privateState = createVaultsPrivateState(bytes32());
      await expectRejects(() => cancelAt(sim, id, START + 400n), 'Only the depositor can cancel');
      expect(sim.ledger().vaults.member(id)).toBe(true);
    });

    it('lets one depositor make vaults for different payees and cancel each one separately', async () => {
      const sim = await deploy();
      const payee2 = userAddress();
      const first = await createVault(sim);
      const second = (await sim.at(T0).call('createVault', payee2, REFUND, 2n * TOTAL, START, END)).result;

      const out = await cancelAt(sim, first, START + 400n);
      expect(paidByAddress(out.effects)).toEqual({ [hex(PAYEE)]: star(400n), [hex(REFUND)]: star(600n) });
      expect(out.ledger.vaults.member(first)).toBe(false);

      const v2 = out.ledger.vaults.lookup(second);
      expect(v2.payee.bytes).toEqual(payee2.bytes);
      expect((await claimAt(sim, second, START + 400n)).result).toBe(star(800n)); // 2 NIGHT * 400/1000
      await cancelAt(sim, second, START + 500n);
      expect(sim.ledger().vaults.isEmpty()).toBe(true);
    });

    it('rejects a key from a different vault', async () => {
      const sim = await deploy();
      await createVault(sim); // vault 0, depositor key
      sim.privateState = createVaultsPrivateState(bytes32());
      const other = await createVault(sim); // vault 1, other key
      sim.privateState = createVaultsPrivateState(DEPOSITOR_SK);
      await expectRejects(() => cancelAt(sim, other, START + 400n), 'Only the depositor can cancel');
    });

    it('rejects a time after the block time', async () => {
      const sim = await deploy();
      const id = await createVault(sim);
      await expectRejects(() => sim.at(START).call('cancel', id, START + 900n), 'The time is in the future');
    });

    // docs/private-vault/DESIGN.md, finding F1: without a lower limit on
    // `now`, the depositor could cancel with an old time and take back what
    // is due to the payee.
    it('the depositor cannot cancel with an old time to take back what is due to the payee', async () => {
      const sim = await deploy();
      const id = await createVault(sim);
      // At START + 900, 900 is due to the payee. The attack: now = START + 1.
      const block = START + 900n;
      await expectRejects(() => sim.at(block).call('cancel', id, START + 1n), 'The time is too old');
      await expectRejects(() => sim.at(block).call('cancel', id, block - MAX_DELAY), 'The time is too old');
      expect(sim.ledger().vaults.member(id)).toBe(true);
      const out = await sim.at(block).call('cancel', id, block - MAX_DELAY + 1n);
      expect(paidByAddress(out.effects)).toEqual({ [hex(PAYEE)]: star(301n), [hex(REFUND)]: star(699n) });
    });
  });
});

// The depositor key comes from a root secret that the
// user can recover, and the store has no fixed password.
describe('depositor key and private store (LP-06)', () => {
  it('vaultsSecretKeyFrom gives the same 32-byte key for the same root, and a different key for a different root', () => {
    const root = bytes32();
    expect(vaultsSecretKeyFrom(root)).toEqual(vaultsSecretKeyFrom(root));
    expect(vaultsSecretKeyFrom(root)).toHaveLength(32);
    expect(vaultsSecretKeyFrom(bytes32())).not.toEqual(vaultsSecretKeyFrom(root));
  });

  it('the key is not the root, and not the note key of the same root', () => {
    const root = bytes32();
    expect(vaultsSecretKeyFrom(root)).not.toEqual(root);
    expect(vaultsSecretKeyFrom(root)).not.toEqual(encryptionKeysFromSeed(root).secretKey);
  });

  it('refuses a root with less than 32 bytes, and a depositor key that is not 32 bytes', () => {
    expect(() => vaultsSecretKeyFrom(new Uint8Array(31))).toThrow('32 bytes or more');
    expect(() => createVaultsPrivateState(new Uint8Array(31))).toThrow('32 bytes');
  });

  it('after the private state is lost, the key from the same root cancels the vault', async () => {
    const root = bytes32();
    const sim = await Sim.deploy({ contract: new Contract(witnesses), ledger, privateState: createVaultsPrivateState(vaultsSecretKeyFrom(root)) });
    const id = (await sim.at(T0).call('createVault', PAYEE, REFUND, TOTAL, START, END)).result;
    // The store is lost. A random key cannot cancel.
    sim.privateState = createVaultsPrivateState(bytes32());
    await expectRejects(() => cancelAt(sim, id, START + 250n), 'Only the depositor can cancel');
    // The key from the root (recovered from the backup) can.
    sim.privateState = createVaultsPrivateState(vaultsSecretKeyFrom(root));
    const out = await cancelAt(sim, id, START + 250n);
    expect(paidByAddress(out.effects)).toEqual({ [hex(PAYEE)]: star(250n), [hex(REFUND)]: star(750n) });
  });

  it('ephemeralStore gives a new name and a strong random password each time', () => {
    const a = ephemeralStore();
    const b = ephemeralStore();
    expect(a.name).not.toBe(b.name);
    expect(a.password).not.toBe(b.password);
    expect(() => validatePassword(a.password)).not.toThrow();
    expect(a.password).not.toBe('Vaults-Test-Password');
  });
});
