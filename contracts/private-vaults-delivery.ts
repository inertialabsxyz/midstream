// Delivery of a vault note to the payee (plan.md 4.4, Phase 5).
//
// The payee is not active when the depositor creates the vault, and the
// parties do not exchange secrets off chain. createVault writes the note,
// encrypted to the payee and to the depositor, in the `inbox` of the contract
// (key: the note commitment). Each party scans the inbox with its own key.
//
// Private payment address: the coin public key of the payee wallet (for the
// payouts) and an X25519 public key (for the note). The X25519 key comes from
// the wallet seed, so the seed alone recovers all vaults.
//
// Sealed box (one for each vault, for two recipients). The scheme is the
// multi-recipient box of midnight-examples examples/voting/src/crypto.ts:
//
//   header     = 0x01 | ephPub(32) | n(1) = 2
//   aad        = header | contract address (32)
//   contentKey = 32 random bytes
//   per recipient i (payee, then depositor):
//     kek_i    = HKDF-SHA256(X25519(eph, encKey_i), salt = ephPub | encKey_i,
//                            info = "private-vault:note:v1", 32)
//     wrap_i   = nonce_i(24) | XChaCha20-Poly1305(kek_i, nonce_i, aad)(contentKey)
//   body       = nonce(24) | XChaCha20-Poly1305(contentKey, nonce,
//                  aad | wrap_payee | wrap_depositor)(padded note)
//   blob       = header | wrap_payee | wrap_depositor | body | 0x01
//
// Difference from the voting box: the body also authenticates both wraps.
// Thus a change to any byte of the blob makes it fail for each recipient.
//
// All blobs have the same size (SEALED_SIZE), so the size shows nothing. The
// last byte is 0x01 because the runtime rejects an Opaque<"Uint8Array"> that
// ends in a zero byte. The header does not name the recipients: the ephemeral
// key is new for each vault.
//
// The circuit cannot read the blob. A scan ignores each entry that does not
// decrypt, or whose note does not open the commitment of its key.

import { createHash } from 'node:crypto';
import { x25519 } from '@noble/curves/ed25519.js';
import { xchacha20poly1305 } from '@noble/ciphers/chacha.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { randomBytes } from '@noble/hashes/utils.js';
import { type Note, type Ledger, pureCircuits } from './managed/private-vaults/contract/index.js';

const VERSION = 0x01;
const NOTE_FORMAT = 0x01;
const INFO = new TextEncoder().encode('private-vault:note:v1');
const RECIPIENTS = 2;
const NONCE = 24;
const TAG = 16;
const WRAP = NONCE + 32 + TAG;
const HEADER = 1 + 32 + 1;
const TRAILER = 0x01;

/** The size of an encoded note: the fields of `Note`, in sequence. */
export const NOTE_SIZE = 32 + 32 + 16 + 8 * 4 + 32 * 4 + 32 + 32;
/** The plaintext size: a format byte, the note, and zero padding. */
export const PLAIN_SIZE = 384;
/** The size of every sealed note in the inbox. */
export const SEALED_SIZE = HEADER + RECIPIENTS * WRAP + NONCE + PLAIN_SIZE + TAG + 1;

const concat = (...parts: Uint8Array[]): Uint8Array => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
};

const equal = (a: Uint8Array, b: Uint8Array): boolean => a.length === b.length && a.every((x, i) => x === b[i]);

const hexToBytes = (hex: string): Uint8Array => new Uint8Array(Buffer.from(hex.replace(/^0x/, ''), 'hex'));
const bytesToHex = (b: Uint8Array): string => Buffer.from(b).toString('hex');

// ---------------------------------------------------------------------------
// Keys and the private payment address

/** The X25519 key pair of one party, for the notes. */
export type EncryptionKeys = { secretKey: Uint8Array; publicKey: Uint8Array };

/** The X25519 key pair that a wallet seed (hex or bytes) gives. */
export const encryptionKeysFromSeed = (seed: string | Uint8Array): EncryptionKeys => {
  const ikm = typeof seed === 'string' ? hexToBytes(seed) : seed;
  const secretKey = hkdf(sha256, ikm, new Uint8Array(0), new TextEncoder().encode('private-vault:x25519:v1'), 32);
  return { secretKey, publicKey: x25519.getPublicKey(secretKey) };
};

/** What a payee gives to a depositor. */
export type PaymentAddress = { coinKey: Uint8Array; encKey: Uint8Array };

const ADDRESS_PREFIX = 'pvault1';

/**
 * The text form of a private payment address:
 * `pvault1` + hex(coinKey | encKey | first 4 bytes of SHA-256 of both).
 * The checksum finds a typing error.
 */
export const encodePaymentAddress = (a: PaymentAddress): string => {
  if (a.coinKey.length !== 32 || a.encKey.length !== 32) throw new Error('Each key must be 32 bytes');
  const body = concat(a.coinKey, a.encKey);
  return ADDRESS_PREFIX + bytesToHex(concat(body, sha256(body).subarray(0, 4)));
};

export const decodePaymentAddress = (text: string): PaymentAddress => {
  if (!text.startsWith(ADDRESS_PREFIX)) throw new Error('Not a private payment address');
  const raw = hexToBytes(text.slice(ADDRESS_PREFIX.length));
  if (raw.length !== 68) throw new Error('A private payment address has 68 bytes');
  const body = raw.subarray(0, 64);
  if (!equal(raw.subarray(64), sha256(body).subarray(0, 4))) throw new Error('Incorrect checksum');
  const encKey = body.slice(32);
  if (!isUsableKey(encKey)) throw new Error('The encryption key is not a usable X25519 key');
  return { coinKey: body.slice(0, 32), encKey };
};

/** False for a low-order X25519 key: nobody could decrypt with it. */
export const isUsableKey = (key: Uint8Array): boolean => {
  if (key.length !== 32) return false;
  try {
    x25519.getSharedSecret(x25519.utils.randomSecretKey(), key);
    return true;
  } catch {
    return false;
  }
};

// ---------------------------------------------------------------------------
// Note encoding

const be = (v: bigint, size: number): Uint8Array => {
  if (v < 0n || v >= 1n << BigInt(8 * size)) throw new Error(`Value does not fit in ${size} bytes`);
  const out = new Uint8Array(size);
  for (let i = size - 1; i >= 0; i--) {
    out[i] = Number(v & 0xffn);
    v >>= 8n;
  }
  return out;
};
const fromBe = (b: Uint8Array): bigint => b.reduce((v, x) => (v << 8n) | BigInt(x), 0n);

/** The note as NOTE_SIZE bytes. */
export const encodeNote = (n: Note): Uint8Array =>
  concat(
    n.coin.nonce,
    n.coin.color,
    be(n.coin.value, 16),
    be(n.total, 8),
    be(n.claimed, 8),
    be(n.start, 8),
    be(n.end, 8),
    n.payee.coinKey.bytes,
    n.payee.encKey,
    n.depositor.coinKey.bytes,
    n.depositor.encKey,
    n.rho,
    n.salt,
  );

export const decodeNote = (b: Uint8Array): Note => {
  if (b.length !== NOTE_SIZE) throw new Error(`A note has ${NOTE_SIZE} bytes`);
  let at = 0;
  const take = (k: number) => b.slice(at, (at += k));
  return {
    coin: { nonce: take(32), color: take(32), value: fromBe(take(16)) },
    total: fromBe(take(8)),
    claimed: fromBe(take(8)),
    start: fromBe(take(8)),
    end: fromBe(take(8)),
    payee: { coinKey: { bytes: take(32) }, encKey: take(32) },
    depositor: { coinKey: { bytes: take(32) }, encKey: take(32) },
    rho: take(32),
    salt: take(32),
  };
};

// ---------------------------------------------------------------------------
// Sealed box

const kek = (shared: Uint8Array, ephPub: Uint8Array, recipient: Uint8Array): Uint8Array =>
  hkdf(sha256, shared, concat(ephPub, recipient), INFO, 32);

/**
 * Encrypts `note` to the payee and the depositor keys in the note. The blob is
 * bound to `contractAddress` (hex): it does not decrypt for another contract.
 */
export const sealNote = (note: Note, contractAddress: string): Uint8Array => {
  const recipients = [note.payee.encKey, note.depositor.encKey];
  for (const r of recipients) if (!isUsableKey(r)) throw new Error('A recipient key is not a usable X25519 key');
  const plain = new Uint8Array(PLAIN_SIZE);
  plain[0] = NOTE_FORMAT;
  plain.set(encodeNote(note), 1);
  const contentKey = randomBytes(32);
  const eph = x25519.utils.randomSecretKey();
  const ephPub = x25519.getPublicKey(eph);
  const header = concat(Uint8Array.of(VERSION), ephPub, Uint8Array.of(RECIPIENTS));
  const aad = concat(header, hexToBytes(contractAddress));
  const wraps = recipients.map((r) => {
    const nonce = randomBytes(NONCE);
    return concat(nonce, xchacha20poly1305(kek(x25519.getSharedSecret(eph, r), ephPub, r), nonce, aad).encrypt(contentKey));
  });
  const nonce = randomBytes(NONCE);
  const body = concat(nonce, xchacha20poly1305(contentKey, nonce, concat(aad, ...wraps)).encrypt(plain));
  const blob = concat(header, ...wraps, body, Uint8Array.of(TRAILER));
  if (blob.length !== SEALED_SIZE) throw new Error('Internal error: incorrect sealed size');
  return blob;
};

/**
 * Decrypts a blob with one secret key. Returns undefined if the blob has an
 * incorrect form, is not for this key or this contract, or was changed.
 */
export const openNote = (blob: Uint8Array, secretKey: Uint8Array, contractAddress: string): Note | undefined => {
  if (blob.length !== SEALED_SIZE || blob[0] !== VERSION || blob[HEADER - 1] !== RECIPIENTS) return undefined;
  if (blob[SEALED_SIZE - 1] !== TRAILER) return undefined;
  const ephPub = blob.subarray(1, 33);
  let shared: Uint8Array;
  try {
    shared = x25519.getSharedSecret(secretKey, ephPub);
  } catch {
    return undefined;
  }
  const key = kek(shared, ephPub, x25519.getPublicKey(secretKey));
  const aad = concat(blob.subarray(0, HEADER), hexToBytes(contractAddress));
  const bodyAt = HEADER + RECIPIENTS * WRAP;
  const bodyAad = concat(aad, blob.subarray(HEADER, bodyAt));
  for (let i = 0; i < RECIPIENTS; i++) {
    const at = HEADER + i * WRAP;
    let contentKey: Uint8Array;
    try {
      contentKey = xchacha20poly1305(key, blob.subarray(at, at + NONCE), aad).decrypt(blob.subarray(at + NONCE, at + WRAP));
    } catch {
      continue;
    }
    try {
      const plain = xchacha20poly1305(contentKey, blob.subarray(bodyAt, bodyAt + NONCE), bodyAad).decrypt(
        blob.subarray(bodyAt + NONCE, SEALED_SIZE - 1),
      );
      if (plain[0] !== NOTE_FORMAT || plain.subarray(1 + NOTE_SIZE).some((x) => x !== 0)) return undefined;
      return decodeNote(plain.subarray(1, 1 + NOTE_SIZE));
    } catch {
      return undefined;
    }
  }
  return undefined;
};

// ---------------------------------------------------------------------------
// Inbox scan

/** A vault that a scan found: the first note, and its commitment. */
export type FoundVault = { commitment: Uint8Array; note: Note; role: 'payee' | 'depositor' };

/**
 * Scans the inbox of the ledger with one secret key. Gives each note that
 * decrypts, opens the commitment of its key, and is a leaf of `notes`. Each
 * other entry is ignored, also an entry that is not a valid blob.
 */
export const scanInbox = (ledger: Ledger, keys: EncryptionKeys, contractAddress: string): FoundVault[] => {
  const found: FoundVault[] = [];
  for (const [commitment, blob] of ledger.inbox) {
    let note: Note | undefined;
    try {
      note = openNote(blob, keys.secretKey, contractAddress);
    } catch {
      note = undefined;
    }
    if (note === undefined) continue;
    if (!equal(pureCircuits.noteCommitment(note), commitment)) continue;
    if (ledger.notes.findPathForLeaf(commitment) === undefined) continue;
    const role = equal(note.payee.encKey, keys.publicKey) ? 'payee' : equal(note.depositor.encKey, keys.publicKey) ? 'depositor' : undefined;
    if (role === undefined) continue;
    found.push({ commitment, note, role });
  }
  return found;
};

/** A short fingerprint of a key, for logs (not secret). */
export const keyFingerprint = (key: Uint8Array): string => createHash('sha256').update(key).digest('hex').slice(0, 16);
