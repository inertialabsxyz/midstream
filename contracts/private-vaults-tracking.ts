// Note tracking without messages (plan.md 4.5, Phase 6).
//
// After a claim, both parties can calculate the next note of the vault from
// the old note and the value `now` of the claim, which is public in the claim
// transaction:
//
//   claimed' = released(now)                (the formula of releasedAt)
//   salt'    = nextSalt(rho, salt)          (pure circuit of the contract)
//   coin'    = the change coin of sendShielded:
//              nonce' = evolve(nonce), same color, value = total - claimed'
//
// The change nonce is the expression that the compiler makes for the change
// output of `sendShielded` (contracts/managed/private-vaults/contract/index.js):
//   upgradeFromTransient(transientHash<Vector<2, Field>>(
//     [field("midnight:kernel:nonce_evolve/2"), degradeToTransient(nonce)]))
// It uses only the input nonce (plan.md fact 14). Note: the payout coin uses
// the domain "midnight:kernel:nonce_evolve", and the change coin uses
// "midnight:kernel:nonce_evolve/2". The sim tests compare this with the
// circuit, so a compiler change that changes it makes them fail.
//
// The DApp then checks the calculated note against the chain: the claim
// transaction must insert its commitment (see src/private-vault-scan.ts).

import {
  CompactTypeField,
  CompactTypeVector,
  convertBytesToUint,
  degradeToTransient,
  transientHash,
  upgradeFromTransient,
} from '@midnight-ntwrk/midnight-js-protocol/v9/compact-runtime';
import { type Note, pureCircuits } from './managed/private-vaults/contract/index.js';

const CHANGE_NONCE_DOMAIN = new TextEncoder().encode('midnight:kernel:nonce_evolve/2');
const FIELD_MAX = 52435875175126190479447740508185965837690552500527637822603658699938581184512n;
const VECTOR_2_FIELD = new CompactTypeVector(2, CompactTypeField);

/** The nonce of the change coin that `sendShielded` makes from a coin with `nonce`. */
export const changeNonce = (nonce: Uint8Array): Uint8Array =>
  upgradeFromTransient(
    transientHash(VECTOR_2_FIELD, [
      convertBytesToUint(FIELD_MAX, CHANGE_NONCE_DOMAIN.length, CHANGE_NONCE_DOMAIN, 'Field', '<standard library>'),
      degradeToTransient(nonce),
    ]),
  );

/** The amount released at time t (the circuit releasedAt): rounded down. */
export const releasedAt = (n: Note, t: bigint): bigint => {
  if (t <= n.start) return 0n;
  if (t >= n.end) return n.total;
  return (n.total * (t - n.start)) / (n.end - n.start);
};

/**
 * The note after a claim at `now`. Undefined when the claim releases all of
 * the total: then the vault is complete and there is no next note.
 */
export const noteAfterClaim = (n: Note, now: bigint): Note | undefined => {
  const released = releasedAt(n, now);
  if (released <= n.claimed) throw new Error('Nothing is due at this time: no claim is possible');
  if (released === n.total) return undefined;
  return {
    ...n,
    claimed: released,
    coin: { nonce: changeNonce(n.coin.nonce), color: n.coin.color, value: n.total - released },
    salt: pureCircuits.nextSalt(n.rho, n.salt),
  };
};

/** The nullifier of a note (the pure circuit noteNullifier). */
export const nullifierOf = (n: Note): Uint8Array => pureCircuits.noteNullifier(pureCircuits.noteCommitment(n), n.rho);
