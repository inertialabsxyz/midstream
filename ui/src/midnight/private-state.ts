// The private state store: midnight-js levelPrivateStateProvider on
// IndexedDB, AES-GCM encrypted with a passphrase that the user types each
// session. The passphrase is kept in memory only.
//
// This store holds secrets that the user cannot get back from the chain:
//   - the secret key of the depositor of a NIGHT vault (without it, the
//     depositor cannot cancel);
//   - the X25519 note key of the private vault (without it, the user cannot
//     find the vaults; keep a backup, see note-key.ts).
// Thus the store is persistent. There is no recovery if the browser data is
// deleted or the passphrase is lost.
import type { PrivateStateProvider } from '@midnight-ntwrk/midnight-js-types';
import { levelPrivateStateProvider } from '@midnight-ntwrk/midnight-js-level-private-state-provider';
import { validatePassword } from '@midnight-ntwrk/midnight-js-utils';

export const DB_NAME = 'linear-pay-ui';

/**
 * The provider checks the password only when it decrypts a value. A canary
 * entry under a reserved address makes an incorrect passphrase fail at
 * unlock time, not later in a transaction. A contract address is a hash, so
 * no contract has an address of all zeros.
 */
export const RESERVED_ADDRESS = '00'.repeat(32);
const CANARY_ID = 'canary';

export class WrongPassphraseError extends Error {
  constructor(cause: unknown) {
    super('This passphrase does not open the private state of this wallet account in this browser.', { cause });
    this.name = 'WrongPassphraseError';
  }
}

/** Throws a PasswordValidationError if the passphrase is too weak (16+ characters, 3 classes). */
export const checkPassphrase = (passphrase: string): void => validatePassword(passphrase);

/**
 * A private state provider for one contract. Do not use one provider for two
 * contracts: midnight-js keeps the contract address in the provider during a
 * call. `accountId`: the shielded coin public key of the wallet, so that two
 * wallet accounts in one browser have different stores.
 */
export const openPrivateState = <PSI extends string, PS>(accountId: string, passphrase: string): PrivateStateProvider<PSI, PS> =>
  levelPrivateStateProvider<PSI, PS>({
    midnightDbName: DB_NAME,
    accountId,
    privateStoragePasswordProvider: () => passphrase,
    cryptoBackend: 'webcrypto',
  });

/** Opens the store and checks the passphrase against the canary. */
export async function unlockPrivateState(accountId: string, passphrase: string): Promise<void> {
  const store = openPrivateState<string, { ok: true }>(accountId, passphrase).forContract(RESERVED_ADDRESS);
  let existing: { ok: true } | null;
  try {
    existing = await store.get(CANARY_ID);
  } catch (e) {
    throw new WrongPassphraseError(e);
  }
  if (existing === null) await store.set(CANARY_ID, { ok: true });
}
