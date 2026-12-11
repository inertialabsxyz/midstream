// Witnesses for the timed vault contract (contracts/vaults.compact).
//
// A witness runs on the device of the caller. The circuit cannot trust the
// value that it gets, so the contract verifies each value:
//   - localSecretKey: the hash of the key must agree with the stored depositor key.
//   - divide: the circuit checks the quotient and the remainder.

import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';
import type { WitnessContext } from '@midnight-ntwrk/midnight-js-protocol/v9/compact-runtime';
import type { Ledger } from './managed/vaults/contract';

export type VaultsPrivateState = {
  /** The secret key of the depositor. Keep it: without it, you cannot cancel a vault. */
  readonly secretKey: Uint8Array;
};

/** The smallest root secret that vaultsSecretKeyFrom accepts, in bytes. */
export const MIN_ROOT_SIZE = 32;
const DEPOSITOR_INFO = new TextEncoder().encode('night-vault:depositor:v1');

/**
 * The depositor secret key of the NIGHT vault, from a root secret that the
 * user can recover: the wallet seed (Node.js), or the note key of the private
 * vault (browser, in its recovery key file). HKDF-SHA256 with its own label,
 * so the result is independent of the other keys from the same root.
 *
 * A random key that only one store holds is lost with the store. The
 * depositor then cannot cancel its vaults (docs/AUDIT.md, LP-06). With this
 * key, the root secret recovers it.
 */
export const vaultsSecretKeyFrom = (root: Uint8Array): Uint8Array => {
  if (root.length < MIN_ROOT_SIZE) throw new Error(`The root secret must have ${MIN_ROOT_SIZE} bytes or more, not ${root.length}`);
  return hkdf(sha256, root, new Uint8Array(0), DEPOSITOR_INFO, 32);
};

/**
 * Makes a private state with the depositor secret key. There is no default:
 * give vaultsSecretKeyFrom(root), so that the key can be recovered. A test
 * can give a random key.
 */
export const createVaultsPrivateState = (secretKey: Uint8Array): VaultsPrivateState => {
  if (secretKey.length !== 32) throw new Error('The depositor secret key must be 32 bytes');
  return { secretKey };
};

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
