// The note key from the user's passphrase (recovery without a backup file).
//
// A browser wallet does not give its seed to a DApp, and a key from a wallet
// signature does not work: a Midnight wallet signs with random data, so each
// signature of the same message is different.
// Thus the app derives the X25519 note key from the passphrase that the user
// types, and the coin public key of the wallet:
//
//   secret = HKDF-SHA256(Argon2id(passphrase, salt), info)
//   salt   = SHA-256("midstream:note-key-salt:v1" || coin public key)
//
// The same wallet and the same passphrase give the same key in any browser.
//
// Risk: the coin public key is not secret (it is in the payment address and
// in the notes). Anyone who knows it can guess passphrases offline, and test
// each guess against the inbox of the contract. A correct guess shows the
// vaults of the user and lets the attacker cancel them (the tokens go to the
// payee and the depositor, not to the attacker). Argon2id makes each guess
// slow, and the app requires a strong passphrase. A change of the passphrase
// changes the key: keep the old key (the app keeps all keys).
import { argon2idAsync } from '@noble/hashes/argon2.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { encryptionKeysFromSecret, type EncryptionKeys } from './private-vaults-delivery.js';

/**
 * Argon2id parameters: 64 MiB, 3 passes, 1 lane (above the OWASP minimum of
 * 19 MiB and 2 passes). About 0.6 s in Node, 1 to 2 s in a browser. Do not
 * change them: other values give a different key.
 */
export const NOTE_KEY_KDF = { m: 65_536, t: 3, p: 1, dkLen: 32 } as const;

const enc = new TextEncoder();
const SALT_DOMAIN = enc.encode('midstream:note-key-salt:v1');
const INFO = enc.encode('midstream:note-key-from-passphrase:v1');

/** The salt for an account: its 32-byte coin public key, with a domain. */
export function noteKeySalt(coinPublicKey: Uint8Array): Uint8Array {
  if (coinPublicKey.length !== 32) throw new Error(`A coin public key has 32 bytes, not ${coinPublicKey.length}`);
  const input = new Uint8Array(SALT_DOMAIN.length + 32);
  input.set(SALT_DOMAIN);
  input.set(coinPublicKey, SALT_DOMAIN.length);
  return sha256(input);
}

/**
 * The note key of the account with this coin public key and passphrase. The
 * passphrase is normalized (Unicode NFKC), so that the same text typed on a
 * different system gives the same key. The caller must check the strength of
 * the passphrase first.
 */
export async function noteKeyFromPassphrase(passphrase: string, coinPublicKey: Uint8Array): Promise<EncryptionKeys> {
  return noteKeyFromStretched(await stretchPassphrase(passphrase, coinPublicKey));
}

/**
 * The Argon2id output for this passphrase and account (1 to 2 s in a
 * browser). Other secrets come from it with HKDF and a different `info`, so
 * the app runs Argon2id one time and then forgets the passphrase.
 */
export async function stretchPassphrase(passphrase: string, coinPublicKey: Uint8Array): Promise<Uint8Array> {
  if (passphrase.length === 0) throw new Error('The passphrase is empty');
  return argon2idAsync(enc.encode(passphrase.normalize('NFKC')), noteKeySalt(coinPublicKey), NOTE_KEY_KDF);
}

/** The note key from the output of stretchPassphrase. */
export const noteKeyFromStretched = (stretched: Uint8Array): EncryptionKeys =>
  encryptionKeysFromSecret(hkdf(sha256, stretched, undefined, INFO, 32));
