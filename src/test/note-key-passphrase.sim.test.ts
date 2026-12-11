// The note key from the passphrase (contracts/note-key-passphrase.ts).
import { describe, expect, it } from 'vitest';
import { randomBytes } from '@noble/hashes/utils.js';
import { noteKeyFromPassphrase, noteKeySalt } from '../../contracts/note-key-passphrase.js';

describe('note key from the passphrase', () => {
  const account = randomBytes(32);
  const pass = 'Ridge-Lantern-58-quartz';

  it('the same account and passphrase give the same key', async () => {
    const a = await noteKeyFromPassphrase(pass, account);
    const b = await noteKeyFromPassphrase(pass, account);
    expect(a.publicKey).toEqual(b.publicKey);
    expect(a.secretKey).toEqual(b.secretKey);
  });

  it('a different passphrase or account gives a different key', async () => {
    const a = await noteKeyFromPassphrase(pass, account);
    expect((await noteKeyFromPassphrase(`${pass}!`, account)).publicKey).not.toEqual(a.publicKey);
    expect((await noteKeyFromPassphrase(pass, randomBytes(32))).publicKey).not.toEqual(a.publicKey);
  });

  it('normalizes the passphrase (NFKC): the same text in two Unicode forms gives the same key', async () => {
    const composed = 'Café-Lantern-58-quartz'; // é as one code point
    const decomposed = 'Café-Lantern-58-quartz'; // e + combining accent
    expect(composed).not.toBe(decomposed);
    expect((await noteKeyFromPassphrase(composed, account)).publicKey).toEqual((await noteKeyFromPassphrase(decomposed, account)).publicKey);
  });

  // A fixed vector: if this changes, existing users cannot find their vaults.
  it('gives the fixed test vector', async () => {
    const k = await noteKeyFromPassphrase('Ridge-Lantern-58-quartz', new Uint8Array(32).fill(7));
    expect(Buffer.from(k.publicKey).toString('hex')).toBe(VECTOR);
  });

  it('refuses an empty passphrase and a wrong-size account key', async () => {
    await expect(noteKeyFromPassphrase('', account)).rejects.toThrow(/empty/);
    expect(() => noteKeySalt(new Uint8Array(31))).toThrow(/32 bytes/);
  });
});

const VECTOR = 'aa257ef59a6ba6ae0f3ac1db2bd4aff30dbc71738b758c5477dd28bbfe82451c';
