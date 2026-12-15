// The store password (app/src/midnight/private-state.ts): the app keeps it,
// and not the passphrase, in memory. A store of an earlier version (password
// = passphrase) moves to the store password at unlock.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomBytes } from '@noble/hashes/utils.js';
import { validatePassword } from '@midnight-ntwrk/midnight-js-utils';
import { noteKeyFromPassphrase, noteKeyFromStretched, stretchPassphrase } from '../../contracts/note-key-passphrase.js';
import {
  RESERVED_ADDRESS,
  WrongPassphraseError,
  openPrivateState,
  storePasswordFromStretched,
  unlockPrivateState,
} from '../../app/src/midnight/private-state.js';

describe('store password', () => {
  it('is deterministic, strong, and not the passphrase', () => {
    for (let i = 0; i < 200; i++) {
      const s = randomBytes(32);
      const p = storePasswordFromStretched(s);
      expect(storePasswordFromStretched(s)).toBe(p);
      expect(() => validatePassword(p)).not.toThrow();
    }
  });

  it('the note key from one Argon2id run is the note key from the passphrase', async () => {
    const account = randomBytes(32);
    const pass = 'Ridge-Lantern-58-quartz';
    const stretched = await stretchPassphrase(pass, account);
    expect(noteKeyFromStretched(stretched).publicKey).toEqual((await noteKeyFromPassphrase(pass, account)).publicKey);
    expect(storePasswordFromStretched(stretched)).not.toContain(pass);
  });
});

describe('unlock and migration', () => {
  // The provider makes its LevelDB under the current folder in Node.
  const cwd = process.cwd();
  let dir: string;
  beforeAll(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'midstream-store-'));
    process.chdir(dir);
  });
  afterAll(() => {
    process.chdir(cwd);
    rmSync(dir, { recursive: true, force: true });
  });

  const pass = 'Ridge-Lantern-58-quartz';
  const stretched = randomBytes(32);
  const storePassword = storePasswordFromStretched(stretched);

  it('moves a store of an earlier version to the store password, and keeps its data', async () => {
    const account = 'aa'.repeat(32);
    // An earlier version: the passphrase is the password, with a canary and data.
    const old = openPrivateState<string, unknown>(account, pass).forContract(RESERVED_ADDRESS);
    await old.set('canary', { ok: true });
    await old.set('privateVaultExtraNoteKeys', { secretKeysHex: ['11'.repeat(32)] });

    await unlockPrivateState(account, storePassword, pass);

    const now = openPrivateState<string, unknown>(account, storePassword).forContract(RESERVED_ADDRESS);
    expect(await now.get('privateVaultExtraNoteKeys')).toEqual({ secretKeysHex: ['11'.repeat(32)] });
    // The passphrase no longer opens the store.
    await expect(openPrivateState<string, unknown>(account, pass).forContract(RESERVED_ADDRESS).get('canary')).rejects.toThrow();
    // A second unlock does not migrate again.
    await unlockPrivateState(account, storePassword, pass);
  });

  it('a new store uses the store password', async () => {
    const account = 'bb'.repeat(32);
    await unlockPrivateState(account, storePassword, pass);
    expect(await openPrivateState<string, unknown>(account, storePassword).forContract(RESERVED_ADDRESS).get('canary')).toEqual({ ok: true });
  });

  it('refuses a wrong passphrase', async () => {
    const account = 'bb'.repeat(32);
    const other = storePasswordFromStretched(randomBytes(32));
    await expect(unlockPrivateState(account, other, 'Other-Lantern-58-quartz')).rejects.toBeInstanceOf(WrongPassphraseError);
  });
});
