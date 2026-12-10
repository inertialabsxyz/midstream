// Witnesses for the private timed vault (contracts/private-vaults.compact).
//
// A witness runs on the device of the caller. The circuit verifies each value:
//   - noteOpening: the commitment of the note must be a leaf of `notes`.
//   - notePath: the path must be for that commitment, and its root must be a
//     root of `notes` (now or before).
//   - coinIndex: an incorrect mt_index makes a coin spend that the chain rejects.
//   - divide: the circuit checks the quotient and the remainder.

import { randomBytes } from 'node:crypto';
import type { MerkleTreePath, WitnessContext } from '@midnight-ntwrk/midnight-js-protocol/v9/compact-runtime';
import type { Ledger, Note } from './managed/private-vaults/contract';

export type PrivateVaultsPrivateState = {
  /** The note that the next claim or cancel spends. */
  readonly note?: Note;
  /** The Zswap Merkle tree index of `note.coin`. */
  readonly coinIndex: bigint;
};

export const createPrivateVaultsPrivateState = (note?: Note, coinIndex = 0n): PrivateVaultsPrivateState => ({
  note,
  coinIndex,
});

type Ctx = WitnessContext<Ledger, PrivateVaultsPrivateState>;

export const privateVaultsWitnesses = {
  noteOpening: ({ privateState }: Ctx): [PrivateVaultsPrivateState, Note] => {
    if (privateState.note === undefined) throw new Error('The private state has no note');
    return [privateState, privateState.note];
  },

  coinIndex: ({ privateState }: Ctx): [PrivateVaultsPrivateState, bigint] => [privateState, privateState.coinIndex],

  // The path in the ledger state that the call runs against. A commitment is
  // a leaf only one time, because each note has a new salt.
  notePath: ({ privateState, ledger }: Ctx, commitment: Uint8Array): [PrivateVaultsPrivateState, MerkleTreePath<Uint8Array>] => {
    const path = ledger.notes.findPathForLeaf(commitment);
    if (path === undefined) throw new Error('The note commitment is not in the tree');
    return [privateState, path];
  },

  divide: ({ privateState }: Ctx, numerator: bigint, denominator: bigint): [PrivateVaultsPrivateState, [bigint, bigint]] => [
    privateState,
    [numerator / denominator, numerator % denominator],
  ],
};

/** A new random 32-byte value, for `rho` and the first `salt` of a note. */
export const random32 = (): Uint8Array => new Uint8Array(randomBytes(32));
