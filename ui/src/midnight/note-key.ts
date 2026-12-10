// The X25519 note key of the private vault, in the browser.
//
// In the Node tests the key comes from the wallet seed
// (encryptionKeysFromSeed). A browser wallet does not give its seed to a
// DApp. Thus the browser makes a random key one time and keeps it in the
// encrypted private state store, under the reserved address. The user must
// download a backup: without the key, nobody can find the vaults of the
// user again (the funds stay locked in the contract).
import { encryptionKeysFromSecret, randomEncryptionKeys, type EncryptionKeys } from '../../../contracts/private-vaults-delivery.js';
import { bytesToHex, hexToBytes } from './common';
import { RESERVED_ADDRESS, openPrivateState } from './private-state';
import type { Session } from './providers';

const NOTE_KEY_ID = 'privateVaultNoteKey';
const BACKUP_PREFIX = 'linear-pay-note-key-v1:';

type Stored = { secretKeyHex: string };

const store = (s: Session) => openPrivateState<string, Stored>(s.coinPublicKey, s.passphrase).forContract(RESERVED_ADDRESS);

/** The note key of this wallet account in this browser, or null. */
export async function loadNoteKey(s: Session): Promise<EncryptionKeys | null> {
  const v = await store(s).get(NOTE_KEY_ID);
  return v === null ? null : encryptionKeysFromSecret(hexToBytes(v.secretKeyHex));
}

export async function saveNoteKey(s: Session, keys: EncryptionKeys): Promise<void> {
  await store(s).set(NOTE_KEY_ID, { secretKeyHex: bytesToHex(keys.secretKey) });
}

export const newNoteKey = (): EncryptionKeys => randomEncryptionKeys();

/** The backup text. It is a secret: anybody with it can read the notes of the vaults. */
export const backupText = (keys: EncryptionKeys): string => BACKUP_PREFIX + bytesToHex(keys.secretKey);

export function parseBackup(text: string): EncryptionKeys {
  const t = text.trim();
  if (!t.startsWith(BACKUP_PREFIX)) throw new Error(`A backup starts with ${BACKUP_PREFIX}`);
  return encryptionKeysFromSecret(hexToBytes(t.slice(BACKUP_PREFIX.length)));
}
