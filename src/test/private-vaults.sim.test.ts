// In-memory tests for the private timed vault (Phase 2 version).
//
//   make test-sim
//
// Sim does not check that a coin exists or that an mt_index is correct. The
// devnet suite (private-vaults.test.ts) checks these with real proofs.

import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  type Note,
  PrivateVaultsContract,
  createPrivateVaultsPrivateState,
  privateVaultsLedger,
  privateVaultsPureCircuits,
  privateVaultsWitnesses,
} from '../../contracts';
import { simCoin } from './coins.js';
import { assertNotInPublicState, findInPublicState } from './privacy.js';
import { Sim, expectRejects, shieldedOutputs, shieldedPaidByRecipient, shieldedSpent } from './sim.js';

const bytes32 = () => new Uint8Array(randomBytes(32));
const hex = (u: Uint8Array) => Buffer.from(u).toString('hex');
const party = () => ({ coinKey: { bytes: bytes32() }, encKey: bytes32() });

const COLOR = bytes32();
const PAYEE = party();
const DEPOSITOR = party();
const payeeHex = hex(PAYEE.coinKey.bytes);
const depositorHex = hex(DEPOSITOR.coinKey.bytes);

// The release period: 1000 seconds, so 1 second releases 0.1% of the total.
const T0 = 1_800_000_000n;
const START = T0 + 100n;
const END = START + 1000n;
const TOTAL = 1000n;

const { noteCommitment, nextSalt } = privateVaultsPureCircuits;

const newNote = (total = TOTAL, start = START, end = END): Note => ({
  coin: simCoin(total, COLOR),
  total,
  claimed: 0n,
  start,
  end,
  payee: PAYEE,
  depositor: DEPOSITOR,
  rho: bytes32(),
  salt: bytes32(),
});

const deploy = (w = privateVaultsWitnesses) =>
  Sim.deploy({
    contract: new PrivateVaultsContract(w),
    ledger: privateVaultsLedger,
    privateState: createPrivateVaultsPrivateState(),
  });

type VaultSim = Awaited<ReturnType<typeof deploy>>;

/** Creates a vault at time T0, and puts its note in the private state. */
const createVault = async (sim: VaultSim, note = newNote()) => {
  const out = await sim.at(T0).call('createVault', note);
  sim.privateState = createPrivateVaultsPrivateState(note, 7n);
  return out;
};

/** Claims at block time t with now = t, and keeps the new note in the private state. */
const claimAt = async (sim: VaultSim, t: bigint) => {
  const out = await sim.at(t).call('claim', t);
  sim.privateState = createPrivateVaultsPrivateState(out.result, 8n);
  return out;
};
const cancelAt = (sim: VaultSim, t: bigint) => sim.at(t).call('cancel', t);

describe('private vault (in memory)', () => {
  describe('createVault', () => {
    it('takes the coin and stores only the note commitment', async () => {
      const sim = await deploy();
      const note = newNote();
      const out = await sim.at(T0).call('createVault', note);

      expect(out.ledger.notes.size()).toBe(1n);
      expect(out.ledger.notes.member(noteCommitment(note))).toBe(true);
      // The coin goes to the contract: one coin received, no payout.
      expect(out.effects.claimedShieldedReceives).toHaveLength(1);
      expect(shieldedPaidByRecipient(out.zswap)).toEqual({});
    });

    it('rejects an amount of zero', async () => {
      const sim = await deploy();
      await expectRejects(() => sim.at(T0).call('createVault', newNote(0n)), 'The amount must be greater than zero');
    });

    it('rejects an end time that is not after the start time', async () => {
      const sim = await deploy();
      await expectRejects(
        () => sim.at(T0).call('createVault', newNote(TOTAL, START, START)),
        'The end time must be after the start time',
      );
    });

    it('rejects a new note with claimed > 0', async () => {
      const sim = await deploy();
      await expectRejects(
        () => sim.at(T0).call('createVault', { ...newNote(), claimed: 1n }),
        'A new note must have claimed = 0',
      );
    });

    it('rejects a coin value that is not the total', async () => {
      const sim = await deploy();
      const note = newNote();
      await expectRejects(
        () => sim.at(T0).call('createVault', { ...note, coin: { ...note.coin, value: TOTAL - 1n } }),
        'The coin value must be the total',
      );
    });
  });

  describe('claim', () => {
    it('pays nothing before the start time', async () => {
      const sim = await deploy();
      await createVault(sim);
      await expectRejects(() => claimAt(sim, START), 'Nothing is due');
    });

    it('pays the linear amount (25%) to the payee, and makes a new note with the change coin', async () => {
      const sim = await deploy();
      const { ledger: before } = await createVault(sim);
      const old = sim.privateState.note!;
      const out = await claimAt(sim, START + 250n);

      expect(shieldedPaidByRecipient(out.zswap)).toEqual({ [payeeHex]: 250n });
      expect(shieldedSpent(out.zswap)).toHaveLength(1);
      expect(shieldedSpent(out.zswap)[0]!.mt_index).toBe(7n);

      const next = out.result;
      expect(next.claimed).toBe(250n);
      expect(next.coin.value).toBe(750n);
      expect(next.salt).toEqual(nextSalt(old.rho, old.salt));
      // The change coin goes back to the contract, and it is the coin of the new note.
      const change = shieldedOutputs(out.zswap).filter((o) => !o.toUser);
      expect(change).toHaveLength(1);
      expect(change[0]!.coin).toEqual(next.coin);

      expect(before.notes.member(noteCommitment(old))).toBe(true);
      expect(out.ledger.notes.member(noteCommitment(old))).toBe(false);
      expect(out.ledger.notes.member(noteCommitment(next))).toBe(true);
      expect(out.ledger.notes.size()).toBe(1n);
    });

    it('pays only the new amount on a second claim', async () => {
      const sim = await deploy();
      await createVault(sim);
      await claimAt(sim, START + 250n);
      const out = await claimAt(sim, START + 400n);
      expect(shieldedPaidByRecipient(out.zswap)).toEqual({ [payeeHex]: 150n });
      expect(out.result.claimed).toBe(400n);
      expect(out.result.coin.value).toBe(600n);
    });

    it('rejects a second claim when nothing more is due', async () => {
      const sim = await deploy();
      await createVault(sim);
      await claimAt(sim, START + 250n);
      await expectRejects(() => claimAt(sim, START + 250n), 'Nothing is due');
    });

    it('pays the remainder at the end time, and the vault has no note after it', async () => {
      const sim = await deploy();
      await createVault(sim);
      await claimAt(sim, START + 250n);
      const out = await claimAt(sim, END);
      expect(shieldedPaidByRecipient(out.zswap)).toEqual({ [payeeHex]: 750n });
      expect(shieldedOutputs(out.zswap).filter((o) => !o.toUser)).toHaveLength(0);
      expect(out.result.claimed).toBe(TOTAL);
      expect(out.ledger.notes.size()).toBe(0n);
    });

    it('rounds down, and pays all of the total at the end', async () => {
      const sim = await deploy();
      await createVault(sim, newNote(1000n, START, START + 3n));
      const first = await claimAt(sim, START + 1n);
      expect(shieldedPaidByRecipient(first.zswap)).toEqual({ [payeeHex]: 333n });
      const last = await claimAt(sim, START + 3n);
      expect(shieldedPaidByRecipient(last.zswap)).toEqual({ [payeeHex]: 667n });
    });

    it('lets any user with the note start a claim, and still pays only the payee', async () => {
      const sim = await deploy();
      await createVault(sim);
      sim.as(hex(bytes32()));
      const out = await claimAt(sim, START + 500n);
      expect(shieldedPaidByRecipient(out.zswap)).toEqual({ [payeeHex]: 500n });
    });

    it('rejects a time after the block time', async () => {
      const sim = await deploy();
      await createVault(sim);
      await expectRejects(() => sim.at(START + 100n).call('claim', START + 101n), 'The time is in the future');
    });

    it('rejects a divide witness that gives an incorrect result', async () => {
      const sim = await deploy({
        ...privateVaultsWitnesses,
        divide: (ctx, n, d) => {
          const [ps, [q, r]] = privateVaultsWitnesses.divide(ctx, n, d);
          return [ps, [q + 1n, r]];
        },
      });
      await createVault(sim);
      await expectRejects(() => claimAt(sim, START + 250n), 'Incorrect division');
    });

    it('rejects a spent note (the old note after a claim)', async () => {
      const sim = await deploy();
      await createVault(sim);
      const old = sim.privateState.note!;
      await claimAt(sim, START + 250n);
      sim.privateState = createPrivateVaultsPrivateState(old, 7n);
      await expectRejects(() => claimAt(sim, START + 500n), 'Unknown note');
    });
  });

  describe('incorrect opening', () => {
    // Each case changes one field of the note. The commitment is then
    // different, so the contract does not know the note.
    const changes: Record<string, (n: Note) => Note> = {
      'coin.nonce': (n) => ({ ...n, coin: { ...n.coin, nonce: bytes32() } }),
      'coin.color': (n) => ({ ...n, coin: { ...n.coin, color: bytes32() } }),
      'coin.value': (n) => ({ ...n, coin: { ...n.coin, value: n.coin.value + 1n } }),
      total: (n) => ({ ...n, total: n.total + 1n }),
      claimed: (n) => ({ ...n, claimed: n.claimed + 1n }),
      start: (n) => ({ ...n, start: n.start - 1n }),
      end: (n) => ({ ...n, end: n.end + 1n }),
      'payee.coinKey': (n) => ({ ...n, payee: { ...n.payee, coinKey: { bytes: bytes32() } } }),
      'payee.encKey': (n) => ({ ...n, payee: { ...n.payee, encKey: bytes32() } }),
      'depositor.coinKey': (n) => ({ ...n, depositor: { ...n.depositor, coinKey: { bytes: bytes32() } } }),
      'depositor.encKey': (n) => ({ ...n, depositor: { ...n.depositor, encKey: bytes32() } }),
      rho: (n) => ({ ...n, rho: bytes32() }),
      salt: (n) => ({ ...n, salt: bytes32() }),
    };

    for (const [field, change] of Object.entries(changes)) {
      it(`rejects a claim and a cancel with a changed ${field}`, async () => {
        const sim = await deploy();
        await createVault(sim);
        sim.privateState = createPrivateVaultsPrivateState(change(sim.privateState.note!), 7n);
        await expectRejects(() => claimAt(sim, START + 500n), 'Unknown note');
        await expectRejects(() => cancelAt(sim, START + 500n), 'Unknown note');
      });
    }
  });

  describe('cancel', () => {
    it('before the start time, refunds all of it to the depositor', async () => {
      const sim = await deploy();
      await createVault(sim);
      const out = await cancelAt(sim, START);
      expect(shieldedPaidByRecipient(out.zswap)).toEqual({ [depositorHex]: TOTAL });
      expect(out.ledger.notes.size()).toBe(0n);
    });

    it('during the period, pays the payee what is due and refunds the remainder', async () => {
      const sim = await deploy();
      await createVault(sim);
      const out = await cancelAt(sim, START + 250n);
      expect(shieldedPaidByRecipient(out.zswap)).toEqual({ [payeeHex]: 250n, [depositorHex]: 750n });
      expect(out.ledger.notes.size()).toBe(0n);
    });

    it('after a claim, pays the payee only the new amount', async () => {
      const sim = await deploy();
      await createVault(sim);
      await claimAt(sim, START + 250n);
      const out = await cancelAt(sim, START + 400n);
      expect(shieldedPaidByRecipient(out.zswap)).toEqual({ [payeeHex]: 150n, [depositorHex]: 600n });
    });

    it('after the end time, pays all that remains to the payee', async () => {
      const sim = await deploy();
      await createVault(sim);
      await claimAt(sim, START + 250n);
      const out = await cancelAt(sim, END + 10n);
      expect(shieldedPaidByRecipient(out.zswap)).toEqual({ [payeeHex]: 750n });
    });

    it('rejects a time after the block time', async () => {
      const sim = await deploy();
      await createVault(sim);
      await expectRejects(() => sim.at(START + 100n).call('cancel', START + 101n), 'The time is in the future');
    });
  });

  describe('public state', () => {
    it('has the commitment, and not the coin or any note field', async () => {
      const sim = await deploy();
      const { ledger: l1 } = await createVault(sim);
      const note = sim.privateState.note!;
      const { ledger: l2, result: next } = await claimAt(sim, START + 250n);

      // Control: the commitment is public on purpose.
      expect(findInPublicState(l1, noteCommitment(note))).not.toBeNull();
      expect(findInPublicState(l2, noteCommitment(next))).not.toBeNull();

      for (const l of [l1, l2]) {
        assertNotInPublicState(l, {
          'coin nonce': note.coin.nonce,
          'change coin nonce': next.coin.nonce,
          'token color': COLOR,
          'payee coin key': PAYEE.coinKey.bytes,
          'payee encryption key': PAYEE.encKey,
          'depositor coin key': DEPOSITOR.coinKey.bytes,
          'depositor encryption key': DEPOSITOR.encKey,
          rho: note.rho,
          salt: note.salt,
          'next salt': next.salt,
        });
      }
    });
  });
});
