// The X25519 note keys of the private vault, in the browser.
//
// The MAIN key comes from the passphrase and the wallet's coin public key
// (contracts/note-key-passphrase.ts). The same wallet and passphrase give the
// same key in any browser: the user finds the vaults again without a file.
// The payment address and new vaults use the main key.
//
// EXTRA keys: keys that the passphrase cannot make again. These are the
// random key of an earlier app version (NOTE_KEY_ID), and keys that the user
// restored from a backup file. They are in the encrypted private state store
// of this browser. The app scans with all keys, so the vaults of an old key
// still show. A backup file holds all keys.
import { encryptionKeysFromSecret, type EncryptionKeys } from '../../../contracts/private-vaults-delivery.js';
import { noteKeyFromPassphrase } from '../../../contracts/note-key-passphrase.js';
import { bytesToHex, hexToBytes } from './common';
import { RESERVED_ADDRESS, openPrivateState } from './private-state';
import type { Session } from './providers';

/** The random key of the earlier app version. Read only. */
const LEGACY_KEY_ID = 'privateVaultNoteKey';
const EXTRA_KEYS_ID = 'privateVaultExtraNoteKeys';
const BACKUP_V1 = 'midstream-note-key-v1:';
const BACKUP_V2 = 'midstream-note-keys-v2:';

export type NoteKeys = {
  /** From the passphrase. The payment address and new vaults use it. */
  main: EncryptionKeys;
  /** Keys that the passphrase cannot make again (older or restored keys). */
  extra: EncryptionKeys[];
};

type Stored = { secretKeyHex: string } | { secretKeysHex: string[] };

const store = (s: Session) => openPrivateState<string, Stored>(s.coinPublicKey, s.passphrase).forContract(RESERVED_ADDRESS);

const same = (a: EncryptionKeys, b: EncryptionKeys) => bytesToHex(a.publicKey) === bytesToHex(b.publicKey);

/** The keys without duplicates, and without the main key. */
const others = (main: EncryptionKeys, keys: EncryptionKeys[]): EncryptionKeys[] =>
  keys.filter((k, i) => !same(k, main) && keys.findIndex((x) => same(x, k)) === i);

/** All keys, the main key first. */
export const allKeys = (k: NoteKeys): EncryptionKeys[] => [k.main, ...k.extra];

/** Makes the main key from the passphrase (1 to 2 s), and reads the extra keys of this browser. */
export async function loadNoteKeys(s: Session): Promise<NoteKeys> {
  const main = await noteKeyFromPassphrase(s.passphrase, hexToBytes(s.coinPublicKey));
  const st = store(s);
  const legacy = await st.get(LEGACY_KEY_ID);
  const saved = await st.get(EXTRA_KEYS_ID);
  const keys: EncryptionKeys[] = [];
  if (legacy && 'secretKeyHex' in legacy) keys.push(encryptionKeysFromSecret(hexToBytes(legacy.secretKeyHex)));
  if (saved && 'secretKeysHex' in saved) keys.push(...saved.secretKeysHex.map((h) => encryptionKeysFromSecret(hexToBytes(h))));
  return { main, extra: others(main, keys) };
}

/** Adds keys (from a backup file) as extra keys. Returns the new set and the number of new keys. */
export async function addNoteKeys(s: Session, current: NoteKeys, add: EncryptionKeys[]): Promise<{ keys: NoteKeys; added: number }> {
  const extra = others(current.main, [...current.extra, ...add]);
  await store(s).set(EXTRA_KEYS_ID, { secretKeysHex: extra.map((k) => bytesToHex(k.secretKey)) });
  return { keys: { main: current.main, extra }, added: extra.length - current.extra.length };
}

/** The backup text: all keys. It is a secret: anybody with it can read the notes of the vaults. */
export const backupText = (k: NoteKeys): string => BACKUP_V2 + allKeys(k).map((x) => bytesToHex(x.secretKey)).join(',');

/** Reads a backup text of this version (all keys) or of the earlier version (one key). */
export function parseBackup(text: string): EncryptionKeys[] {
  const t = text.trim();
  const hexes = t.startsWith(BACKUP_V2)
    ? t.slice(BACKUP_V2.length).split(',')
    : t.startsWith(BACKUP_V1)
      ? [t.slice(BACKUP_V1.length)]
      : null;
  if (!hexes) throw new Error(`A backup starts with ${BACKUP_V2} (or ${BACKUP_V1})`);
  return hexes.map((h) => encryptionKeysFromSecret(hexToBytes(h.trim())));
}
