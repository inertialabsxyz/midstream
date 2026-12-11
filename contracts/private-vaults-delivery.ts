// Delivery of a vault note to the payee (plan.md 4.4, Phase 5).
//
// The payee is not active when the depositor creates the vault, and the
// parties do not exchange secrets off chain. createVault writes the note,
// encrypted to the payee and to the depositor, in the `inbox` of the contract
// (key: the note commitment). Each party scans the inbox with its own key.
//
// Private payment address: the coin public key of the payee wallet (for the
// payouts), an X25519 public key (for the note) and, in the long form, the
// Zswap encryption public key of the payee wallet. In the Node tests the
// X25519 key comes from the wallet seed, so the seed alone recovers all
// vaults. A browser wallet does not give its seed to the DApp: the browser
// DApp makes a random X25519 key and keeps a backup of it (ui/).
//
// The Zswap encryption public key is necessary for a payout to the party that
// is not the caller (additionalCoinEncPublicKeyMappings). Note format 0x02
// puts the Zswap keys of both parties in the sealed note, after the note, so
// that each party can cancel or claim without a message.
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
// All blobs of one format have the same size, so the size shows nothing about
// the note. Formats 0x01 and 0x02 have SEALED_SIZE, format 0x03 (with a vault
// name) has SEALED_SIZE_NAMED: the plaintext is 64 bytes larger. The
// last byte is 0x01 because the runtime rejects an Opaque<"Uint8Array"> that
// ends in a zero byte. The header does not name the recipients: the ephemeral
// key is new for each vault.
//
// The circuit cannot read the blob. A scan ignores each entry that does not
// decrypt, or whose note does not open the commitment of its key.
//
// Plaintext (PLAIN_SIZE bytes, format 0x03: PLAIN_SIZE_NAMED bytes):
//   format 0x01: 0x01 | note (NOTE_SIZE) | zeros
//   format 0x02: 0x02 | note (NOTE_SIZE) | payee Zswap enc key (32)
//                     | depositor Zswap enc key (32) | zeros
//   format 0x03: 0x03 | note (NOTE_SIZE) | payee Zswap enc key (32)
//                     | depositor Zswap enc key (32)
//                     | name length (1) | name (UTF-8, max 63 bytes) | zeros
//
// The vault name is a short text from the depositor, for both parties (for
// example "Rent, March"). It is encrypted as the note. The other party wrote
// it: show it as plain text, and do not trust it as a fact.
//
// This module has no Node.js imports, because the browser DApp uses it too.

import { x25519 } from '@noble/curves/ed25519.js';
import { xchacha20poly1305 } from '@noble/ciphers/chacha.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { randomBytes } from '@noble/hashes/utils.js';
import { type Note, type Ledger, pureCircuits } from './managed/private-vaults/contract/index.js';

const VERSION = 0x01;
/** The plaintext format without the Zswap keys. */
const NOTE_FORMAT = 0x01;
/** The plaintext format with the Zswap encryption keys of both parties. */
const NOTE_FORMAT_ZSWAP = 0x02;
/** The plaintext format with the Zswap keys and a vault name. */
const NOTE_FORMAT_NAMED = 0x03;
const ZSWAP_KEY = 32;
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
/** The plaintext size of format 0x03: 64 bytes more, for the vault name. */
export const PLAIN_SIZE_NAMED = PLAIN_SIZE + 64;
/** The size of every sealed note of format 0x03. */
export const SEALED_SIZE_NAMED = SEALED_SIZE + 64;
/** The largest vault name, in UTF-8 bytes. */
export const VAULT_NAME_MAX = 63;

const utf8 = new TextEncoder();
const strictUtf8 = new TextDecoder('utf-8', { fatal: true });

/**
 * Checks a vault name, and gives it in its normal form (Unicode NFC, no
 * spaces at the start or the end). Throws if the name has more than
 * VAULT_NAME_MAX bytes in UTF-8, or has a control character or a
 * bidirectional control (these can make a text look different from what it
 * is). An empty name is permitted.
 */
export const checkVaultName = (name: string): string => {
  const n = name.normalize('NFC').trim();
  if (/[\p{Cc}\u2028\u2029\u200e\u200f\u202a-\u202e\u2066-\u2069]/u.test(n)) {
    throw new Error('The name has a control character');
  }
  const size = utf8.encode(n).length;
  if (size > VAULT_NAME_MAX) throw new Error(`The name has ${size} bytes. The maximum is ${VAULT_NAME_MAX} bytes (UTF-8)`);
  return n;
};

/** The name in a format 0x03 plaintext, or undefined if the field is not valid. */
const readName = (field: Uint8Array): string | undefined => {
  const size = field[0];
  if (size > VAULT_NAME_MAX || field.subarray(1 + size).some((x) => x !== 0)) return undefined;
  try {
    const name = strictUtf8.decode(field.subarray(1, 1 + size));
    return checkVaultName(name) === name ? name : undefined;
  } catch {
    return undefined;
  }
};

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

const hexToBytes = (hex: string): Uint8Array => {
  const h = hex.replace(/^0x/, '');
  if (h.length % 2 !== 0 || /[^0-9a-fA-F]/.test(h)) throw new Error('Not a hex string');
  const out = new Uint8Array(h.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(h.slice(2 * i, 2 * i + 2), 16);
  return out;
};
const bytesToHex = (b: Uint8Array): string => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');

// ---------------------------------------------------------------------------
// Keys and the private payment address

/** The X25519 key pair of one party, for the notes. */
export type EncryptionKeys = { secretKey: Uint8Array; publicKey: Uint8Array };

/** The smallest wallet seed that encryptionKeysFromSeed accepts, in bytes. */
export const MIN_SEED_SIZE = 32;

/**
 * The X25519 key pair that a wallet seed gives. The seed is bytes, or hex
 * text. It must have MIN_SEED_SIZE bytes or more.
 *
 * A short seed gives a key that anyone can calculate (an empty seed, or 1
 * byte: 256 possible keys). With that key, anyone can open all notes of the
 * party and cancel its vaults (docs/AUDIT.md, LP-05). Thus a short seed, or
 * a text that is not hex (for example a mnemonic), makes this function throw.
 * For a mnemonic wallet, give the seed bytes that BIP-39 derives from the
 * words, not the words.
 */
export const encryptionKeysFromSeed = (seed: string | Uint8Array): EncryptionKeys => {
  let ikm: Uint8Array;
  try {
    ikm = typeof seed === 'string' ? hexToBytes(seed) : seed;
  } catch {
    throw new Error('The seed is not hex text. For a mnemonic, give the BIP-39 seed bytes, not the words');
  }
  if (ikm.length < MIN_SEED_SIZE) throw new Error(`The seed must have ${MIN_SEED_SIZE} bytes or more, not ${ikm.length}`);
  const secretKey = hkdf(sha256, ikm, new Uint8Array(0), new TextEncoder().encode('private-vault:x25519:v1'), 32);
  return { secretKey, publicKey: x25519.getPublicKey(secretKey) };
};

/**
 * What a payee gives to a depositor. `zswapEncKey`: the Zswap encryption
 * public key of the payee wallet. The browser DApp needs it to cancel (the
 * payout to the payee).
 */
export type PaymentAddress = { coinKey: Uint8Array; encKey: Uint8Array; zswapEncKey?: Uint8Array };

const ADDRESS_PREFIX = 'pvault1';

/**
 * The text form of a private payment address:
 * `pvault1` + hex(coinKey | encKey | [zswapEncKey] | first 4 bytes of SHA-256
 * of the keys). The short form has 68 bytes, the long form 100 bytes. The
 * checksum finds a typing error.
 */
export const encodePaymentAddress = (a: PaymentAddress): string => {
  if (a.coinKey.length !== 32 || a.encKey.length !== 32) throw new Error('Each key must be 32 bytes');
  if (a.zswapEncKey !== undefined && a.zswapEncKey.length !== ZSWAP_KEY) throw new Error('Each key must be 32 bytes');
  const body = a.zswapEncKey ? concat(a.coinKey, a.encKey, a.zswapEncKey) : concat(a.coinKey, a.encKey);
  return ADDRESS_PREFIX + bytesToHex(concat(body, sha256(body).subarray(0, 4)));
};

export const decodePaymentAddress = (text: string): PaymentAddress => {
  if (!text.startsWith(ADDRESS_PREFIX)) throw new Error('Not a private payment address');
  let raw: Uint8Array;
  try {
    raw = hexToBytes(text.slice(ADDRESS_PREFIX.length));
  } catch {
    throw new Error('A private payment address is hex after pvault1');
  }
  if (raw.length !== 68 && raw.length !== 100) throw new Error('A private payment address has 68 or 100 bytes');
  const body = raw.subarray(0, raw.length - 4);
  if (!equal(raw.subarray(raw.length - 4), sha256(body).subarray(0, 4))) throw new Error('Incorrect checksum');
  const encKey = body.slice(32, 64);
  if (!isUsableKey(encKey)) throw new Error('The encryption key is not a usable X25519 key');
  return raw.length === 100 ? { coinKey: body.slice(0, 32), encKey, zswapEncKey: body.slice(64) } : { coinKey: body.slice(0, 32), encKey };
};

/** A new random X25519 key pair (the browser DApp: no wallet seed). */
export const randomEncryptionKeys = (): EncryptionKeys => {
  const secretKey = x25519.utils.randomSecretKey();
  return { secretKey, publicKey: x25519.getPublicKey(secretKey) };
};

/** The key pair of a 32-byte X25519 secret key (for example, from a backup). */
export const encryptionKeysFromSecret = (secretKey: Uint8Array): EncryptionKeys => {
  if (secretKey.length !== 32) throw new Error('An X25519 secret key has 32 bytes');
  return { secretKey: secretKey.slice(), publicKey: x25519.getPublicKey(secretKey) };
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

/** The Zswap encryption public keys of the two parties (32 bytes each). */
export type ZswapKeys = { payee: Uint8Array; depositor: Uint8Array };

/**
 * Encrypts `note` to the payee and the depositor keys in the note. The blob is
 * bound to `contractAddress` (hex): it does not decrypt for another contract.
 * With `zswapKeys`, the plaintext has format 0x02 and also holds them. With
 * `zswapKeys` and `name` (also an empty name), the plaintext has format 0x03
 * and the blob has SEALED_SIZE_NAMED bytes. checkVaultName must accept the
 * name without a change.
 */
export const sealNote = (note: Note, contractAddress: string, zswapKeys?: ZswapKeys, name?: string): Uint8Array => {
  const recipients = [note.payee.encKey, note.depositor.encKey];
  for (const r of recipients) if (!isUsableKey(r)) throw new Error('A recipient key is not a usable X25519 key');
  if (name !== undefined && zswapKeys === undefined) throw new Error('A vault name needs the Zswap keys (format 0x03)');
  if (name !== undefined && checkVaultName(name) !== name) throw new Error('The vault name is not in its normal form (checkVaultName)');
  const plain = new Uint8Array(name === undefined ? PLAIN_SIZE : PLAIN_SIZE_NAMED);
  plain[0] = name !== undefined ? NOTE_FORMAT_NAMED : zswapKeys ? NOTE_FORMAT_ZSWAP : NOTE_FORMAT;
  plain.set(encodeNote(note), 1);
  if (zswapKeys) {
    if (zswapKeys.payee.length !== ZSWAP_KEY || zswapKeys.depositor.length !== ZSWAP_KEY) throw new Error('A Zswap key has 32 bytes');
    plain.set(zswapKeys.payee, 1 + NOTE_SIZE);
    plain.set(zswapKeys.depositor, 1 + NOTE_SIZE + ZSWAP_KEY);
  }
  if (name !== undefined) {
    const bytes = utf8.encode(name);
    plain[1 + NOTE_SIZE + 2 * ZSWAP_KEY] = bytes.length;
    plain.set(bytes, 2 + NOTE_SIZE + 2 * ZSWAP_KEY);
  }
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
  if (blob.length !== (name === undefined ? SEALED_SIZE : SEALED_SIZE_NAMED)) throw new Error('Internal error: incorrect sealed size');
  return blob;
};

/**
 * What a sealed blob holds: the note and, in formats 0x02 and 0x03, the Zswap
 * keys. In format 0x03 also the vault name (it can be empty).
 */
export type OpenedNote = { note: Note; zswapKeys?: ZswapKeys; name?: string };

/**
 * Decrypts a blob with one secret key. Returns undefined if the blob has an
 * incorrect form, is not for this key or this contract, or was changed.
 */
export const openNote = (blob: Uint8Array, secretKey: Uint8Array, contractAddress: string): Note | undefined =>
  openSealed(blob, secretKey, contractAddress)?.note;

/** As openNote, but also gives the Zswap keys (formats 0x02, 0x03) and the name (format 0x03). */
export const openSealed = (blob: Uint8Array, secretKey: Uint8Array, contractAddress: string): OpenedNote | undefined => {
  const named = blob.length === SEALED_SIZE_NAMED;
  if (!named && blob.length !== SEALED_SIZE) return undefined;
  if (blob[0] !== VERSION || blob[HEADER - 1] !== RECIPIENTS) return undefined;
  if (blob[blob.length - 1] !== TRAILER) return undefined;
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
        blob.subarray(bodyAt + NONCE, blob.length - 1),
      );
      const note = decodeNote(plain.subarray(1, 1 + NOTE_SIZE));
      // Format 0x03 only in the large blob, formats 0x01 and 0x02 only in the small blob.
      if (named !== (plain[0] === NOTE_FORMAT_NAMED)) return undefined;
      if (plain[0] === NOTE_FORMAT_NAMED) {
        const at = 1 + NOTE_SIZE;
        const name = readName(plain.subarray(at + 2 * ZSWAP_KEY, at + 2 * ZSWAP_KEY + 1 + VAULT_NAME_MAX));
        if (name === undefined || plain.subarray(at + 2 * ZSWAP_KEY + 1 + VAULT_NAME_MAX).some((x) => x !== 0)) return undefined;
        return {
          note,
          zswapKeys: { payee: plain.slice(at, at + ZSWAP_KEY), depositor: plain.slice(at + ZSWAP_KEY, at + 2 * ZSWAP_KEY) },
          name,
        };
      }
      if (plain[0] === NOTE_FORMAT) {
        return plain.subarray(1 + NOTE_SIZE).some((x) => x !== 0) ? undefined : { note };
      }
      if (plain[0] === NOTE_FORMAT_ZSWAP) {
        const at = 1 + NOTE_SIZE;
        if (plain.subarray(at + 2 * ZSWAP_KEY).some((x) => x !== 0)) return undefined;
        return { note, zswapKeys: { payee: plain.slice(at, at + ZSWAP_KEY), depositor: plain.slice(at + ZSWAP_KEY, at + 2 * ZSWAP_KEY) } };
      }
      return undefined;
    } catch {
      return undefined;
    }
  }
  return undefined;
};

// ---------------------------------------------------------------------------
// Inbox scan

/**
 * A vault that a scan found: the first note, its commitment and, in formats
 * 0x02 and 0x03, the Zswap keys. In format 0x03 also the vault name from the
 * depositor.
 */
export type FoundVault = { commitment: Uint8Array; note: Note; role: 'payee' | 'depositor'; zswapKeys?: ZswapKeys; name?: string };

/** What a party scans the inbox with. */
export type ScanIdentity = {
  /** The X25519 keys of the party (the note key). */
  keys: EncryptionKeys;
  /** The coin public key of the party's wallet (32 bytes). The payouts of its role go to this key. */
  coinKey: Uint8Array;
  /**
   * The token colors (32 bytes each) that the party accepts as a PAYEE. A
   * vault in which the party is the payee, of a different token, is ignored.
   * It must not be empty. It does not apply to the depositor role: the
   * depositor chose the token.
   */
  acceptedColors: readonly Uint8Array[];
  /**
   * Optional: the Zswap encryption public key of the party's wallet (32
   * bytes). When it is given, a vault is the party's only if its sealed note
   * has format 0x02 and gives THIS key for each role of the party. Otherwise
   * a payout that the other party makes (for example a cancel by the
   * depositor) would go to a coin that the party's wallet cannot see
   * (docs/AUDIT.md, LP-04). A DApp that pays with the long payment address
   * must give it.
   */
  zswapEncKey?: Uint8Array;
};

/**
 * The role of the party in `note`, or undefined. A role needs BOTH keys of
 * that role: the X25519 key (which only lets the party read the note) and the
 * coin key (which gets the payouts). A note that has only one of them is not
 * for this party (docs/AUDIT.md, LP-03).
 */
const isParty = (p: Note['payee'], id: ScanIdentity): boolean => equal(p.encKey, id.keys.publicKey) && equal(p.coinKey.bytes, id.coinKey);

const roleOf = (note: Note, id: ScanIdentity): FoundVault['role'] | undefined => {
  if (isParty(note.payee, id)) return 'payee';
  if (isParty(note.depositor, id)) return 'depositor';
  return undefined;
};

/**
 * True if the sealed note gives the party's own Zswap key for each role of
 * the party (both roles, if the party is payee and depositor). Always true
 * when the identity has no Zswap key.
 */
const ownZswapKeyAgrees = (note: Note, zswapKeys: ZswapKeys | undefined, id: ScanIdentity): boolean => {
  if (id.zswapEncKey === undefined) return true;
  if (zswapKeys === undefined) return false;
  if (isParty(note.payee, id) && !equal(zswapKeys.payee, id.zswapEncKey)) return false;
  if (isParty(note.depositor, id) && !equal(zswapKeys.depositor, id.zswapEncKey)) return false;
  return true;
};

/**
 * Scans the inbox of the ledger for the vaults of one party. Gives each note
 * that:
 *
 *  - decrypts with the X25519 secret key of the party,
 *  - opens the commitment of its key, and is a leaf of `notes`,
 *  - has both keys of the party (coin key and X25519 key) in one role,
 *  - for the payee role: holds a token in `acceptedColors`,
 *  - if `zswapEncKey` is given: has format 0x02, with that key for each role
 *    of the party.
 *
 * Each other entry is ignored, also an entry that is not a valid blob.
 *
 * The DApp must still show the terms of each found vault to the user (total,
 * start, end, token, and the other party) before the user trusts it. The scan
 * does not know what the parties agreed.
 */
export const scanInbox = (ledger: Ledger, id: ScanIdentity, contractAddress: string): FoundVault[] => {
  if (id.coinKey.length !== 32) throw new Error('The coin key must be 32 bytes');
  if (id.acceptedColors.length === 0) throw new Error('acceptedColors is empty: the scan would accept no payee vault');
  if (id.zswapEncKey !== undefined && id.zswapEncKey.length !== ZSWAP_KEY) throw new Error('The Zswap encryption key must be 32 bytes');
  const found: FoundVault[] = [];
  for (const [commitment, blob] of ledger.inbox) {
    let opened: OpenedNote | undefined;
    try {
      opened = openSealed(blob, id.keys.secretKey, contractAddress);
    } catch {
      opened = undefined;
    }
    if (opened === undefined) continue;
    const { note, zswapKeys, name } = opened;
    if (!equal(pureCircuits.noteCommitment(note), commitment)) continue;
    if (ledger.notes.findPathForLeaf(commitment) === undefined) continue;
    const role = roleOf(note, id);
    if (role === undefined) continue;
    if (role === 'payee' && !id.acceptedColors.some((c) => equal(c, note.coin.color))) continue;
    if (!ownZswapKeyAgrees(note, zswapKeys, id)) continue;
    const v: FoundVault = { commitment, note, role };
    if (zswapKeys) v.zswapKeys = zswapKeys;
    if (name !== undefined) v.name = name;
    found.push(v);
  }
  return found;
};

/**
 * The `additionalCoinEncPublicKeyMappings` for a claim or a cancel of a vault:
 * the Zswap encryption public key (hex) of each coin public key (hex) that
 * can get a payout (plan.md fact 18).
 *
 * The keys of the parties come from the sealed note (format 0x02). The key of
 * the caller ALWAYS comes from the caller's own wallet (`own`), never from the
 * note. Otherwise a depositor could write an incorrect key for the payee in the
 * note, and each claim of the payee would pay a coin that the payee's wallet
 * cannot see (docs/AUDIT.md, LP-04).
 */
export const payoutEncKeyMappings = (
  note: Note,
  zswapKeys: ZswapKeys | undefined,
  own: { coinKey: Uint8Array; zswapEncKey: Uint8Array },
): Map<string, string> => {
  if (own.coinKey.length !== 32 || own.zswapEncKey.length !== ZSWAP_KEY) throw new Error('Each own key must be 32 bytes');
  const m = new Map<string, string>();
  if (zswapKeys) {
    m.set(bytesToHex(note.payee.coinKey.bytes), bytesToHex(zswapKeys.payee));
    m.set(bytesToHex(note.depositor.coinKey.bytes), bytesToHex(zswapKeys.depositor));
  }
  // Last, so that it replaces a key from the note for the same coin key.
  m.set(bytesToHex(own.coinKey), bytesToHex(own.zswapEncKey));
  return m;
};

/** A short fingerprint of a key, for logs (not secret). */
export const keyFingerprint = (key: Uint8Array): string => bytesToHex(sha256(key)).slice(0, 16);
