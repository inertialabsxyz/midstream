// An encrypted file with the synced state of a wallet. With it, the next run
// syncs only the blocks after the saved state, not the full chain history.
//
// The state contains the secret keys of the wallet, so the file is encrypted
// with AES-256-GCM. The key comes from a password (scrypt). The file name is a
// hash of the network and the wallet secret, so a different wallet or network
// never reads the file.
//
// If the chain is reset (for example, a new devnet), the saved state is not
// correct. Delete the file, or set DEPLOY_WALLET_CACHE=0.

import { createCipheriv, createDecipheriv, createHash, randomBytes, scryptSync } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { Logger } from 'pino';
import type { WalletSecret, WalletSnapshot } from './wallet.js';

export const WALLET_CACHE_DIR = path.resolve('midnight-level-db', 'wallet-cache');

interface CacheFile {
  v: 1;
  salt: string;
  iv: string;
  tag: string;
  data: string;
}

export interface WalletCache {
  file: string;
  password: string;
  /** Bound to the ciphertext: a file renamed to another network does not decrypt. */
  aad: Buffer;
}

export function walletCache(network: string, secret: WalletSecret, password: string): WalletCache {
  const id = createHash('sha256').update(`linear-pay-wallet-cache:${network}:${secret.kind}:${secret.value}`).digest('hex');
  return {
    file: path.join(WALLET_CACHE_DIR, `${network}-${id.slice(0, 16)}.json`),
    password,
    aad: Buffer.from(`${network}:${id}`),
  };
}

function key(password: string, salt: Buffer): Buffer {
  return scryptSync(password, salt, 32, { N: 1 << 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
}

/** Reads the saved state. Gives undefined if there is no file or it cannot be read. */
export function loadWalletSnapshot(logger: Logger, cache: WalletCache): WalletSnapshot | undefined {
  if (!existsSync(cache.file)) return undefined;
  try {
    const f = JSON.parse(readFileSync(cache.file, 'utf8')) as CacheFile;
    if (f.v !== 1) throw new Error(`unknown file version ${String(f.v)}`);
    const decipher = createDecipheriv('aes-256-gcm', key(cache.password, Buffer.from(f.salt, 'base64')), Buffer.from(f.iv, 'base64'));
    decipher.setAAD(cache.aad);
    decipher.setAuthTag(Buffer.from(f.tag, 'base64'));
    const plain = Buffer.concat([decipher.update(Buffer.from(f.data, 'base64')), decipher.final()]);
    return JSON.parse(plain.toString('utf8')) as WalletSnapshot;
  } catch (err) {
    logger.warn(
      `Cannot read the saved wallet state ${path.relative(process.cwd(), cache.file)} (wrong password or bad file), ` +
        `so the wallet syncs from the start: ${err instanceof Error ? err.message : String(err)}`,
    );
    return undefined;
  }
}

/** Writes the state. The write is atomic: a stopped run does not leave a bad file. */
export function saveWalletSnapshot(logger: Logger, cache: WalletCache, snapshot: WalletSnapshot): void {
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key(cache.password, salt), iv);
  cipher.setAAD(cache.aad);
  const data = Buffer.concat([cipher.update(JSON.stringify(snapshot), 'utf8'), cipher.final()]);
  const out: CacheFile = {
    v: 1,
    salt: salt.toString('base64'),
    iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
    data: data.toString('base64'),
  };
  mkdirSync(path.dirname(cache.file), { recursive: true, mode: 0o700 });
  const tmp = `${cache.file}.tmp`;
  writeFileSync(tmp, JSON.stringify(out), { mode: 0o600 });
  renameSync(tmp, cache.file);
  logger.info(`Saved the wallet state to ${path.relative(process.cwd(), cache.file)}`);
}
