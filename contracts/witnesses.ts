// Witnesses for the timed vault contract (contracts/vaults.compact).
//
// A witness runs on the device of the caller. The circuit cannot trust the
// value that it gets, so the contract verifies each value:
//   - localSecretKey: the hash of the key must agree with the stored depositor key.
//   - divide: the circuit checks the quotient and the remainder.

import { randomBytes } from 'node:crypto';
import type { WitnessContext } from '@midnight-ntwrk/midnight-js-protocol/v9/compact-runtime';
import type { Ledger } from './managed/vaults/contract';

export type VaultsPrivateState = {
  /** The secret key of the depositor. Keep it: without it, you cannot cancel a vault. */
  readonly secretKey: Uint8Array;
};

/** Makes a private state with a new random secret key. */
export const createVaultsPrivateState = (secretKey: Uint8Array = new Uint8Array(randomBytes(32))): VaultsPrivateState => ({
  secretKey,
});

export const witnesses = {
  localSecretKey: ({ privateState }: WitnessContext<Ledger, VaultsPrivateState>): [VaultsPrivateState, Uint8Array] => [
    privateState,
    privateState.secretKey,
  ],

  divide: (
    { privateState }: WitnessContext<Ledger, VaultsPrivateState>,
    numerator: bigint,
    denominator: bigint,
  ): [VaultsPrivateState, [bigint, bigint]] => [privateState, [numerator / denominator, numerator % denominator]],
};
