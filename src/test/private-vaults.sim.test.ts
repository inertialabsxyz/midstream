// In-memory tests for the private timed vault (Phase 3 version).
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
  sealNote,
  changeNonce,
  noteAfterClaim,
  nullifierOf,
} from '../../contracts';
import { simCoin } from './coins.js';
import { type VaultCall, callTime, chainVaultOf, failedSegmentsOf, transcriptHas } from '../private-vault-scan.js';
import { contractCoinCommitment } from '../coin-index.js';
import { assertNotInPublicState, findInPublicState } from './privacy.js';
import { Sim, expectRejects, shieldedOutputs, shieldedPaidByRecipient, shieldedSpent } from './sim.js';

const bytes32 = () => new Uint8Array(randomBytes(32));
const hex = (u: Uint8Array) => Buffer.from(u).toString('hex');
const party = () => ({ coinKey: { bytes: bytes32() }, encKey: bytes32() });

const COLOR = bytes32();
const PAYEE = party();
const DEPOSITOR = party();
const PARTY_OTHER = party();
const payeeHex = hex(PAYEE.coinKey.bytes);
const depositorHex = hex(DEPOSITOR.coinKey.bytes);

// The release period: 1000 seconds, so 1 second releases 0.1% of the total.
const T0 = 1_800_000_000n;
const START = T0 + 100n;
const END = START + 1000n;
const TOTAL = 1000n;

const { noteCommitment, noteNullifier, nextSalt, maxNowDelay } = privateVaultsPureCircuits;
const MAX_DELAY = maxNowDelay();

type VaultLedger = ReturnType<typeof privateVaultsLedger>;
/** True if the commitment of `note` is a leaf of the note tree. */
const inTree = (l: VaultLedger, note: Note) => l.notes.findPathForLeaf(noteCommitment(note)) !== undefined;
/** True if the nullifier of `note` is in the nullifier set (the note is spent). */
const isSpent = (l: VaultLedger, note: Note) => l.nullifiers.member(nullifierOf(note));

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

/** Calls createVault at T0 with the note and its sealed form (Phase 5). */
const sealedCreate = (sim: VaultSim, note: Note) => sim.at(T0).call('createVault', note, sealNote(note, sim.address));

/** Creates a vault at time T0, and puts its note in the private state. */
const createVault = async (sim: VaultSim, note = newNote()) => {
  const out = await sealedCreate(sim, note);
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
/** Claims at block time `block` with `now`, and keeps the new note in the private state. */
const claimAt2 = async (sim: VaultSim, block: bigint, now: bigint) => {
  const out = await sim.at(block).call('claim', now);
  sim.privateState = createPrivateVaultsPrivateState(out.result, 8n);
  return out;
};

describe('private vault (in memory)', () => {
  describe('createVault', () => {
    it('takes the coin and stores only the note commitment', async () => {
      const sim = await deploy();
      const note = newNote();
      const out = await sealedCreate(sim, note);

      expect(out.ledger.notes.firstFree()).toBe(1n);
      expect(inTree(out.ledger, note)).toBe(true);
      expect(isSpent(out.ledger, note)).toBe(false);
      // The coin goes to the contract: one coin received, no payout.
      expect(out.effects.claimedShieldedReceives).toHaveLength(1);
      expect(shieldedPaidByRecipient(out.zswap)).toEqual({});
    });

    it('rejects an amount of zero', async () => {
      const sim = await deploy();
      await expectRejects(() => sealedCreate(sim, newNote(0n)), 'The amount must be greater than zero');
    });

    it('rejects an end time that is not after the start time', async () => {
      const sim = await deploy();
      await expectRejects(
        () => sealedCreate(sim, newNote(TOTAL, START, START)),
        'The end time must be after the start time',
      );
    });

    it('rejects a new note with claimed > 0', async () => {
      const sim = await deploy();
      await expectRejects(
        () => sealedCreate(sim, { ...newNote(), claimed: 1n }),
        'A new note must have claimed = 0',
      );
    });

    it('rejects a coin value that is not the total', async () => {
      const sim = await deploy();
      const note = newNote();
      await expectRejects(
        () => sealedCreate(sim, { ...note, coin: { ...note.coin, value: TOTAL - 1n } }),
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

      // The old note stays in the tree, and its nullifier marks it as spent.
      expect(isSpent(before, old)).toBe(false);
      expect(inTree(out.ledger, old)).toBe(true);
      expect(isSpent(out.ledger, old)).toBe(true);
      expect(inTree(out.ledger, next)).toBe(true);
      expect(isSpent(out.ledger, next)).toBe(false);
      expect(out.ledger.notes.firstFree()).toBe(2n);
      expect(out.ledger.nullifiers.size()).toBe(1n);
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
      // Two notes (create and claim 1), both spent. The last claim makes no note.
      expect(out.ledger.notes.firstFree()).toBe(2n);
      expect(out.ledger.nullifiers.size()).toBe(2n);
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

    it('rejects a time that is maxNowDelay() or more before the block time, and accepts one second less', async () => {
      expect(MAX_DELAY).toBe(600n);
      const sim = await deploy();
      await createVault(sim);
      const block = START + 900n;
      await expectRejects(() => sim.at(block).call('claim', block - MAX_DELAY), 'The time is too old');
      const out = await claimAt2(sim, block, block - MAX_DELAY + 1n);
      expect(shieldedPaidByRecipient(out.zswap)).toEqual({ [payeeHex]: 301n });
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
      await expectRejects(() => claimAt(sim, START + 500n), 'The note is already spent');
      await expectRejects(() => cancelAt(sim, START + 500n), 'The note is already spent');
    });
  });

  describe('incorrect opening', () => {
    // Each case changes one field of the note. The commitment is then
    // different, and it is not a leaf of the tree. The honest notePath witness
    // cannot find a path for it, so these tests use a dishonest witness: it
    // takes the path of the real note and puts the changed commitment in the
    // leaf. The root of that path is not a root of the tree, so the circuit
    // rejects it.
    let realLeaf: Uint8Array;
    const forgedPath: typeof privateVaultsWitnesses.notePath = (ctx, c) => {
      const path = ctx.ledger.notes.findPathForLeaf(c) ?? { ...ctx.ledger.notes.findPathForLeaf(realLeaf)!, leaf: c };
      return [ctx.privateState, path];
    };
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
        const sim = await deploy({ ...privateVaultsWitnesses, notePath: forgedPath });
        await createVault(sim);
        realLeaf = noteCommitment(sim.privateState.note!);
        sim.privateState = createPrivateVaultsPrivateState(change(sim.privateState.note!), 7n);
        await expectRejects(() => claimAt(sim, START + 500n), 'Unknown note');
        await expectRejects(() => cancelAt(sim, START + 500n), 'Unknown note');
      });
    }
  });

  describe('cancel', () => {
    // Phase 4: either party can cancel. The payouts go to the keys in the
    // note, so the result is the same for each caller.
    const callers = { depositor: depositorHex, payee: payeeHex };

    /** Cancels as `caller`, and checks what all cancels must do. */
    const cancelAs = async (sim: VaultSim, caller: string, t: bigint) => {
      const before = sim.ledger();
      const remaining = sim.privateState.note!.total - sim.privateState.note!.claimed;
      const out = await sim.as(caller).at(t).call('cancel', t);
      // No zero-value coin, to a user or to the contract.
      for (const o of shieldedOutputs(out.zswap)) expect(o.value).toBeGreaterThan(0n);
      // All that remains in the vault goes to the two parties.
      const paid = Object.values(shieldedPaidByRecipient(out.zswap)).reduce((a, b) => a + b, 0n);
      expect(paid).toBe(remaining);
      // One nullifier, and no new note.
      expect(out.ledger.nullifiers.size()).toBe(before.nullifiers.size() + 1n);
      expect(out.ledger.notes.firstFree()).toBe(before.notes.firstFree());
      return out;
    };

    for (const [who, caller] of Object.entries(callers)) {
      describe(`by the ${who}`, () => {
        it('before the start time, refunds all of it to the depositor (one payout)', async () => {
          const sim = await deploy();
          await createVault(sim);
          const out = await cancelAs(sim, caller, START - 50n);
          expect(shieldedPaidByRecipient(out.zswap)).toEqual({ [depositorHex]: TOTAL });
          expect(shieldedOutputs(out.zswap)).toHaveLength(1);
        });

        it('at the start time, nothing is due: refunds all of it to the depositor', async () => {
          const sim = await deploy();
          await createVault(sim);
          const out = await cancelAs(sim, caller, START);
          expect(shieldedPaidByRecipient(out.zswap)).toEqual({ [depositorHex]: TOTAL });
        });

        it('during the period, pays the payee what is due and refunds the remainder', async () => {
          const sim = await deploy();
          await createVault(sim);
          const out = await cancelAs(sim, caller, START + 250n);
          expect(shieldedPaidByRecipient(out.zswap)).toEqual({ [payeeHex]: 250n, [depositorHex]: 750n });
        });

        it('after a claim, pays the payee only the new amount', async () => {
          const sim = await deploy();
          await createVault(sim);
          await claimAt(sim, START + 250n);
          const out = await cancelAs(sim, caller, START + 400n);
          expect(shieldedPaidByRecipient(out.zswap)).toEqual({ [payeeHex]: 150n, [depositorHex]: 600n });
        });

        it('after the end time, pays all to the payee, and sends no zero refund (one payout)', async () => {
          const sim = await deploy();
          await createVault(sim);
          const out = await cancelAs(sim, caller, END + 10n);
          expect(shieldedPaidByRecipient(out.zswap)).toEqual({ [payeeHex]: TOTAL });
          expect(shieldedOutputs(out.zswap)).toHaveLength(1);
        });

        it('after a claim and after the end time, pays all that remains to the payee', async () => {
          const sim = await deploy();
          await createVault(sim);
          await claimAt(sim, START + 250n);
          const out = await cancelAs(sim, caller, END + 10n);
          expect(shieldedPaidByRecipient(out.zswap)).toEqual({ [payeeHex]: 750n });
        });
      });
    }

    it('after a cancel by one party, the other party cannot cancel or claim', async () => {
      const sim = await deploy();
      await createVault(sim);
      await cancelAs(sim, payeeHex, START + 250n);
      sim.as(depositorHex);
      await expectRejects(() => cancelAt(sim, START + 300n), 'The note is already spent');
      await expectRejects(() => claimAt(sim, START + 300n), 'The note is already spent');
    });

    it('rejects a time after the block time', async () => {
      const sim = await deploy();
      await createVault(sim);
      await expectRejects(() => sim.at(START + 100n).call('cancel', START + 101n), 'The time is in the future');
    });

    // DESIGN.md, finding F1: without a lower limit on `now`, the depositor
    // could cancel with an old time and take back what is due to the payee.
    it('the depositor cannot cancel with an old time to take back what is due to the payee', async () => {
      const sim = await deploy();
      await createVault(sim);
      // At START + 900, 900 is due to the payee. The attack: now = START + 1.
      const block = START + 900n;
      sim.as(depositorHex);
      await expectRejects(() => sim.at(block).call('cancel', START + 1n), 'The time is too old');
      await expectRejects(() => sim.at(block).call('cancel', block - MAX_DELAY), 'The time is too old');
      expect(isSpent(sim.ledger(), sim.privateState.note!)).toBe(false);
      // The oldest time that passes moves the cancel back by less than maxNowDelay().
      const out = await sim.at(block).call('cancel', block - MAX_DELAY + 1n);
      expect(shieldedPaidByRecipient(out.zswap)).toEqual({ [payeeHex]: 301n, [depositorHex]: 699n });
    });

    it('a cancel with the time of the block pays the payee all that is due', async () => {
      const sim = await deploy();
      await createVault(sim);
      const out = await sim.as(depositorHex).at(START + 900n).call('cancel', START + 900n);
      expect(shieldedPaidByRecipient(out.zswap)).toEqual({ [payeeHex]: 900n, [depositorHex]: 100n });
    });

    describe('an outsider without the opening', () => {
      const outsider = hex(bytes32());

      it('cannot cancel with no note', async () => {
        const sim = await deploy();
        await createVault(sim);
        sim.privateState = createPrivateVaultsPrivateState();
        await expectRejects(() => sim.as(outsider).at(START + 250n).call('cancel', START + 250n), 'The private state has no note');
      });

      it('cannot cancel with a note that has the correct parties, amounts and times, but a guessed rho and salt', async () => {
        // The outsider knows everything except rho and salt (the worst case).
        const sim = await deploy();
        await createVault(sim);
        const real = sim.privateState.note!;
        sim.privateState = createPrivateVaultsPrivateState({ ...real, rho: bytes32(), salt: bytes32() }, 7n);
        // The honest witness finds no leaf for the guessed note.
        await expectRejects(() => sim.as(outsider).at(START + 250n).call('cancel', START + 250n), 'The note commitment is not in the tree');
      });

      it('cannot cancel with a guessed note and a path of a real note', async () => {
        const realLeaf: { value: Uint8Array } = { value: new Uint8Array() };
        const sim = await deploy({
          ...privateVaultsWitnesses,
          notePath: (ctx, c) => [ctx.privateState, { ...ctx.ledger.notes.findPathForLeaf(realLeaf.value)!, leaf: c }],
        });
        await createVault(sim);
        const real = sim.privateState.note!;
        realLeaf.value = noteCommitment(real);
        sim.privateState = createPrivateVaultsPrivateState({ ...real, rho: bytes32(), salt: bytes32() }, 7n);
        await expectRejects(() => sim.as(outsider).at(START + 250n).call('cancel', START + 250n), 'Unknown note');
        // The vault is not changed: the real note can still be cancelled.
        sim.privateState = createPrivateVaultsPrivateState(real, 7n);
        const out = await sim.as(payeeHex).at(START + 250n).call('cancel', START + 250n);
        expect(shieldedPaidByRecipient(out.zswap)).toEqual({ [payeeHex]: 250n, [depositorHex]: 750n });
      });
    });
  });

  describe('note tree and nullifiers', () => {
    it('rejects a path for a different leaf', async () => {
      // The witness gives the path of another note (a valid path to a real root).
      let other: Uint8Array;
      const sim = await deploy({
        ...privateVaultsWitnesses,
        notePath: (ctx) => [ctx.privateState, ctx.ledger.notes.findPathForLeaf(other)!],
      });
      const otherNote = newNote();
      await createVault(sim, otherNote);
      other = noteCommitment(otherNote);
      await createVault(sim);
      await expectRejects(() => claimAt(sim, START + 250n), 'The path is for a different note');
      await expectRejects(() => cancelAt(sim, START + 250n), 'The path is for a different note');
    });

    it('accepts a claim with a proof against an old root after more inserts', async () => {
      // Keep the path from the time of the create. Then insert more notes, so
      // that the root of the tree changes. The claim uses the old path.
      let saved: ReturnType<VaultLedger['notes']['findPathForLeaf']>;
      const sim = await deploy({ ...privateVaultsWitnesses, notePath: (ctx) => [ctx.privateState, saved!] });
      const note = newNote();
      const { ledger: atCreate } = await createVault(sim, note);
      saved = atCreate.notes.findPathForLeaf(noteCommitment(note));
      const oldRoot = atCreate.notes.root();

      const other = newNote();
      const { ledger: later } = await sealedCreate(sim, other);
      await sealedCreate(sim, newNote());
      expect(later.notes.root()).not.toEqual(oldRoot);

      sim.privateState = createPrivateVaultsPrivateState(note, 7n);
      const out = await claimAt(sim, START + 250n);
      expect(shieldedPaidByRecipient(out.zswap)).toEqual({ [payeeHex]: 250n });
      expect(out.ledger.notes.firstFree()).toBe(4n);
    });

    it('rejects a path whose root was never a root of the tree', async () => {
      const sim = await deploy({
        ...privateVaultsWitnesses,
        notePath: (ctx, c) => {
          const path = ctx.ledger.notes.findPathForLeaf(c)!;
          // Change one sibling: the leaf is correct, but the root is not.
          const [first, ...rest] = path.path;
          return [ctx.privateState, { ...path, path: [{ ...first!, sibling: { field: first!.sibling.field + 1n } }, ...rest] }];
        },
      });
      await createVault(sim);
      await expectRejects(() => claimAt(sim, START + 250n), 'Unknown note');
    });

    it('holds many vaults from one depositor, to the same and to different payees', async () => {
      const sim = await deploy();
      const payee2 = party();
      const notes = [
        newNote(1000n),
        newNote(2000n),
        { ...newNote(3000n), payee: payee2 },
        { ...newNote(4000n), payee: payee2 },
      ];
      for (const n of notes) await sealedCreate(sim, n);

      // Claim each vault at 25 %, in a different sequence from the creates.
      const paid: Record<string, bigint> = {};
      for (const i of [2, 0, 3, 1]) {
        sim.privateState = createPrivateVaultsPrivateState(notes[i]!, BigInt(i));
        const out = await sim.at(START + 250n).call('claim', START + 250n);
        for (const [k, v] of Object.entries(shieldedPaidByRecipient(out.zswap))) paid[k] = (paid[k] ?? 0n) + v;
      }
      expect(paid).toEqual({ [payeeHex]: 250n + 500n, [hex(payee2.coinKey.bytes)]: 750n + 1000n });

      // Cancel one of them: the others are not changed.
      sim.privateState = createPrivateVaultsPrivateState(notes[1]!, 1n);
      await expectRejects(() => sim.at(START + 300n).call('cancel', START + 300n), 'The note is already spent');
      const l = sim.ledger();
      expect(l.notes.firstFree()).toBe(8n);
      expect(l.nullifiers.size()).toBe(4n);
      for (const n of notes) expect(isSpent(l, n)).toBe(true);
    });

    it('gives a nullifier that is different from the commitment, rho and salt', async () => {
      const note = newNote();
      const c = noteCommitment(note);
      const nf = noteNullifier(c, note.rho);
      expect(nullifierOf(note)).toEqual(nf);
      expect(nf).not.toEqual(c);
      expect(nf).not.toEqual(note.rho);
      expect(nf).not.toEqual(note.salt);
      expect(c).not.toEqual(note.rho);
      expect(c).not.toEqual(note.salt);
      // The next note has a new salt, so it has a different nullifier.
      expect(nullifierOf({ ...note, salt: nextSalt(note.rho, note.salt) })).not.toEqual(nf);
      // The order of the inputs is significant.
      expect(noteNullifier(note.rho, c)).not.toEqual(nf);
    });

    it('gives different nullifiers to two notes with the same rho and salt (LP-02)', async () => {
      const a = newNote();
      const b = { ...newNote(1n), rho: a.rho, salt: a.salt };
      expect(nullifierOf(b)).not.toEqual(nullifierOf(a));
      // A change to any one field changes the nullifier.
      expect(nullifierOf({ ...a, total: a.total + 1n })).not.toEqual(nullifierOf(a));
      expect(nullifierOf({ ...a, payee: PARTY_OTHER })).not.toEqual(nullifierOf(a));
    });
  });

  // Phase 6 (plan.md 4.5): each party calculates the next note from the old
  // note and `now` only. These tests compare that with the compiled circuit.
  describe('note tracking without messages', () => {
    it('calculates the change nonce, the salt and the claimed amount of the circuit (3 claims, rounded down)', async () => {
      const sim = await deploy();
      // 999 / 1000 s: each claim rounds down.
      await createVault(sim, newNote(999n));
      let note = sim.privateState.note!;
      for (const t of [START + 3n, START + 333n, START + 777n]) {
        const out = await claimAt(sim, t);
        const calc = noteAfterClaim(note, t)!;
        expect(calc.coin.nonce).toEqual(changeNonce(note.coin.nonce));
        expect(calc).toEqual(out.result);
        // The change coin of the transaction is the coin of the calculated note.
        expect(shieldedOutputs(out.zswap).filter((o) => !o.toUser)[0]!.coin).toEqual(calc.coin);
        expect(inTree(out.ledger, calc)).toBe(true);
        expect(isSpent(out.ledger, note)).toBe(true);
        expect(isSpent(out.ledger, calc)).toBe(false);
        expect(nullifierOf(calc)).toEqual(noteNullifier(noteCommitment(calc), calc.rho));
        note = calc;
      }
    });

    it('gives no next note after a claim of the rest', async () => {
      const sim = await deploy();
      await createVault(sim);
      const note = sim.privateState.note!;
      const out = await claimAt(sim, END + 5n);
      expect(out.result.claimed).toBe(TOTAL);
      expect(noteAfterClaim(note, END + 5n)).toBeUndefined();
    });

    it('callTime reads `now` from the public transcript of a claim and of a cancel', async () => {
      const sim = await deploy();
      await createVault(sim);
      // The form of a decoded transaction that callTime reads.
      const asTx = (entryPoint: string, program: unknown[]) => ({
        intents: new Map([[1, { actions: [{ entryPoint, guaranteedTranscript: { program } }] }]]),
      });
      const claimed = await claimAt2(sim, START + 400n, START + 333n);
      expect(callTime(asTx('claim', claimed.transcript), 'claim')).toBe(START + 333n);
      const cancelled = await sim.at(START + 700n).call('cancel', START + 650n);
      expect(callTime(asTx('cancel', cancelled.transcript), 'cancel')).toBe(START + 650n);
    });

    it('callTime reads `now` when the transcript is fully or partly fallible', async () => {
      const sim = await deploy();
      await createVault(sim);
      const claimed = await claimAt2(sim, START + 400n, START + 333n);
      const program = claimed.transcript as unknown[];
      const asTx = (guaranteed: unknown[] | undefined, fallible: unknown[] | undefined) => ({
        intents: new Map([
          [
            1,
            {
              actions: [
                {
                  entryPoint: 'claim',
                  guaranteedTranscript: guaranteed && { program: guaranteed },
                  fallibleTranscript: fallible && { program: fallible },
                },
              ],
            },
          ],
        ]),
      });
      // Fully fallible: no guaranteed transcript.
      expect(callTime(asTx(undefined, program), 'claim')).toBe(START + 333n);
      // Split after the first `lt`: one time check in each part.
      const split = program.indexOf('lt') + 1;
      expect(split).toBeGreaterThan(0);
      expect(callTime(asTx(program.slice(0, split), program.slice(split)), 'claim')).toBe(START + 333n);
      // The time checks must not be read two times.
      expect(() => callTime(asTx(program, program), 'claim')).toThrow('Expected the time checks');
    });

    it('ignores the fallible transcript of a segment that failed', async () => {
      const sim = await deploy();
      await createVault(sim);
      const note = sim.privateState.note!;
      const claimed = await claimAt2(sim, START + 400n, START + 333n);
      const program = claimed.transcript as unknown[];
      // A fully fallible claim in segment 1 (the key of an intent is its segment id).
      const tx = {
        intents: new Map([[1, { actions: [{ entryPoint: 'claim', guaranteedTranscript: { program: [] }, fallibleTranscript: { program } }] }]]),
      };
      const nf = nullifierOf(note);
      // Segment 1 succeeded (or only another segment failed): the claim is applied.
      for (const failed of [[], [2]]) {
        expect(transcriptHas(tx, 'claim', nf, failed)).toBe(true);
        expect(callTime(tx, 'claim', failed)).toBe(START + 333n);
      }
      // Segment 1 failed: the ledger did not spend the nullifier, so followVault must not select this call.
      expect(transcriptHas(tx, 'claim', nf, [1])).toBe(false);
      expect(() => callTime(tx, 'claim', [1])).toThrow('found []');
    });

    it('failedSegmentsOf reads the result of a transaction from the indexer', () => {
      expect(failedSegmentsOf({ status: 'SUCCESS' })).toEqual([]);
      expect(failedSegmentsOf({ status: 'SUCCESS', segments: null })).toEqual([]);
      expect(
        failedSegmentsOf({
          status: 'PARTIAL_SUCCESS',
          segments: [
            { id: 0, success: true },
            { id: 1, success: false },
            { id: 2, success: true },
            { id: 3, success: false },
          ],
        }),
      ).toEqual([1, 3]);
      // Failed entirely: the ledger applied nothing, so the scan ignores the call.
      expect(failedSegmentsOf({ status: 'FAILURE' })).toBeUndefined();
      // The scan cannot know what the ledger applied: it stops.
      expect(() => failedSegmentsOf({ status: 'PARTIAL_SUCCESS', segments: null }, 'tx1')).toThrow('tx1: partial success');
      expect(() => failedSegmentsOf(undefined, 'tx1')).toThrow('unknown transaction result');
      expect(() => failedSegmentsOf({ status: '%future added value' })).toThrow('unknown transaction result');
    });

    it('the scan flags a vault that it cannot follow, and still follows the other vaults', async () => {
      const sim = await deploy();
      const bad = newNote();
      await createVault(sim, bad);
      // The claim spends the nullifier of `bad`, but the calls below do not have it.
      await claimAt(sim, START + 200n);
      const good = newNote();
      await sealedCreate(sim, good);
      const lost = newNote();
      // A create call with one output: the coin of `note`, at mt_index `start`.
      const createCall = (note: Note, start: number): VaultCall => ({
        entryPoint: 'createVault',
        txId: `create-${start}`,
        identifiers: [`create-${start}`],
        height: start,
        tx: { guaranteedOffer: { outputs: [{ commitment: contractCoinCommitment(note.coin, sim.address) }] } },
        raw: new Uint8Array(),
        zswap: { start, end: start + 1 },
        failedSegments: [],
      });
      const calls = [createCall(bad, 10), createCall(good, 20)];
      const found = (note: Note) => ({ commitment: noteCommitment(note), note, role: 'payee' as const });
      const [a, b, c] = [bad, good, lost].map((n) => chainVaultOf(sim.ledger(), calls, sim.address, found(n)));
      // The nullifier is spent, but no claim or cancel has it: flagged, with the create in its history.
      expect(a!.state).toMatchObject({ status: 'unreadable', reason: expect.stringContaining('no claim or cancel') });
      expect(a!.state.history.map((e) => e.kind)).toEqual(['create']);
      expect(a!.height).toBe(10);
      // The other vault is followed as usual.
      expect(b!.state.status).toBe('open');
      expect(b!.firstCoinIndex).toBe(20n);
      // No createVault call has the coin: flagged.
      expect(c!.state).toMatchObject({ status: 'unreadable', reason: expect.stringContaining('No createVault') });
      expect(c!.firstCoinIndex).toBe(-1n);
    });

    it('rejects a time at which nothing is due', () => {
      const note = { ...newNote(), claimed: 250n };
      expect(() => noteAfterClaim(note, START + 250n)).toThrow('Nothing is due');
    });

    it('the depositor, with only its first note, follows two payee claims and cancels', async () => {
      const sim = await deploy();
      await createVault(sim);
      const first = sim.privateState.note!;
      // The payee claims two times (the private state of the sim is the payee's).
      const times = [START + 200n, START + 450n];
      for (const t of times) await claimAt(sim, t);
      // The depositor knows only `first` and the public times of the claims.
      let note = first;
      for (const t of times) {
        expect(isSpent(sim.ledger(), note)).toBe(true);
        note = noteAfterClaim(note, t)!;
      }
      expect(isSpent(sim.ledger(), note)).toBe(false);
      sim.privateState = createPrivateVaultsPrivateState(note, 9n);
      const out = await sim.as(depositorHex).at(START + 600n).call('cancel', START + 600n);
      expect(shieldedSpent(out.zswap)[0]!.nonce).toEqual(note.coin.nonce);
      expect(shieldedPaidByRecipient(out.zswap)).toEqual({ [payeeHex]: 600n - 450n, [depositorHex]: TOTAL - 600n });
    });
  });

  describe('public state', () => {
    it('has the nullifier and the first commitment (inbox key), and not the coin or any note field', async () => {
      const sim = await deploy();
      const { ledger: l1 } = await createVault(sim);
      const note = sim.privateState.note!;
      const { ledger: l2, result: next } = await claimAt(sim, START + 250n);

      // Control: the nullifier of the spent note is public on purpose.
      expect(findInPublicState(l2, nullifierOf(note))).not.toBeNull();
      // Phase 5: the first commitment is the inbox key (it is also public in
      // the createVault transaction). The tree does not show its leaves: the
      // commitment of the note after a claim is not in public state.
      expect(findInPublicState(l1, noteCommitment(note))).not.toBeNull();
      expect(findInPublicState(l2, noteCommitment(next))).toBeNull();
      // A claim does not write to the inbox.
      expect(l2.inbox.size()).toBe(1n);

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
