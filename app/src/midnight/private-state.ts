// The private state store: midnight-js levelPrivateStateProvider on
// IndexedDB, AES-GCM encrypted with a store password.
//
// The store password comes from the passphrase (Argon2id, then HKDF with its
// own `info`, see storePasswordFromStretched). The app keeps only the store
// password and the note keys in memory, not the passphrase. A script that
// reads the memory of the page gets the store password, but it cannot get
// the passphrase back from it. The user can use the passphrase in other
// places, and a passphrase cannot be changed without new note keys.
// Stores of earlier app versions use the passphrase itself as the password:
// unlockPrivateState moves them to the store password one time.
//
// This store holds a secret that the user cannot get back from the chain:
// the X25519 note key of the private vault. Without it, the user cannot find
// the vaults (keep a backup, see note-key.ts). Thus the store is persistent.
// The store is separate from the store of the developer UI (ui/). There is no recovery if the browser data is
// deleted or the passphrase is lost.
import type { PrivateStateProvider } from '@midnight-ntwrk/midnight-js-types';
import { levelPrivateStateProvider } from '@midnight-ntwrk/midnight-js-level-private-state-provider';
import { validatePassword } from '@midnight-ntwrk/midnight-js-utils';
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';

export const DB_NAME = 'midstream-app';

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

const STORE_INFO = 'midstream:store-password:v1';

const base64url = (b: Uint8Array): string => btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

/**
 * The store password from the Argon2id output (note-key-passphrase.ts
 * stretchPassphrase). The provider refuses a password that fails
 * validatePassword (for example 4 identical or sequential characters). The
 * prefix gives 3 character classes. If a random part fails the other rules,
 * the next counter value is used. The result is deterministic.
 */
export function storePasswordFromStretched(stretched: Uint8Array): string {
  const enc = new TextEncoder();
  for (let i = 0; ; i++) {
    const password = 'Ms!' + base64url(hkdf(sha256, stretched, undefined, enc.encode(`${STORE_INFO}:${i}`), 32));
    try {
      validatePassword(password);
      return password;
    } catch {
      // Try the next counter value.
    }
  }
}

/**
 * A private state provider for one contract. Do not use one provider for two
 * contracts: midnight-js keeps the contract address in the provider during a
 * call. `accountId`: the shielded coin public key of the wallet, so that two
 * wallet accounts in one browser have different stores. `password`: the store
 * password (storePasswordFromStretched).
 */
export const openPrivateState = <PSI extends string, PS>(accountId: string, password: string) =>
  levelPrivateStateProvider<PSI, PS>({
    midnightDbName: DB_NAME,
    accountId,
    privateStoragePasswordProvider: () => password,
    cryptoBackend: 'webcrypto',
  });

const canary = (accountId: string, password: string) =>
  openPrivateState<string, { ok: true }>(accountId, password).forContract(RESERVED_ADDRESS);

const isOldPasswordError = (e: unknown) => e instanceof Error && /Old password is incorrect/.test(e.message);

/**
 * Opens the store with the store password and checks it against the canary.
 * If the store is from an earlier app version (its password is the
 * passphrase itself), re-encrypts it with the store password. After this,
 * the caller can forget the passphrase.
 */
export async function unlockPrivateState(accountId: string, storePassword: string, passphrase: string): Promise<void> {
  let firstError: unknown;
  try {
    const store = canary(accountId, storePassword);
    if ((await store.get(CANARY_ID)) === null) await store.set(CANARY_ID, { ok: true });
    return;
  } catch (e) {
    firstError = e;
  }
  // An earlier version? Then the passphrase opens the canary.
  try {
    await canary(accountId, passphrase).get(CANARY_ID);
  } catch {
    throw new WrongPassphraseError(firstError);
  }
  const provider = openPrivateState(accountId, storePassword);
  // Signing keys first, then the private states (they hold the canary). If
  // the second step fails, the next unlock comes here again. The signing
  // keys then have the new password, and the provider says so with
  // "Old password is incorrect".
  try {
    await provider.changeSigningKeysPassword(() => passphrase, () => storePassword);
  } catch (e) {
    if (!isOldPasswordError(e)) throw e;
  }
  await provider.changePassword(() => passphrase, () => storePassword);
  await canary(accountId, storePassword).get(CANARY_ID);
}
