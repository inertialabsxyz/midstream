// The steps that the deploy scripts share (deploy-private-vaults.ts and
// deploy-demo-token.ts): the network settings, the deploy wallet, its sync
// (with the wallet cache), the NIGHT check, the DUST registration and the
// wait for DUST, the Mainnet checks and the deployments/ file.
//
// Importing this module reads .env.<network> (MIDNIGHT_NETWORK, default local).

import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import pino from 'pino';
import { loadEnv } from 'vite';
import { WebSocket } from 'ws';
import { validatePassword } from '@midnight-ntwrk/midnight-js-utils';
import { nativeToken } from '@midnight-ntwrk/midnight-js-protocol/v9';
import type { EnvironmentConfiguration } from '@midnight-ntwrk/testkit-js';
import type { FacadeState } from '@midnightntwrk/wallet-sdk-facade';
import { getConfig, redactUrl } from '../src/config.js';
import { buildWallet, snapshotWallet, syncWallet, type MidnightWalletProvider, type WalletSecret } from '../src/wallet.js';
import { ephemeralStore, type PrivateStore } from '../src/providers.js';
import { loadWalletSnapshot, saveWalletSnapshot, walletCache, type WalletCache } from '../src/wallet-cache.js';
import { ALICE_SEED } from '../src/test/wallets.js';

// @ts-expect-error WebSocket global assignment for apollo
globalThis.WebSocket = WebSocket;

export const logger = pino({
  level: process.env['LOG_LEVEL'] ?? 'info',
  transport: { target: 'pino-pretty' },
});

export const network = process.env['MIDNIGHT_NETWORK'] ?? 'local';
export const isLocal = network === 'local';

// Values from .env.<network>. A value in the shell is not replaced.
if (!isLocal) {
  for (const [k, v] of Object.entries(loadEnv(network, process.cwd(), ''))) {
    if (process.env[k] === undefined) process.env[k] = v;
  }
}

export const config = getConfig();
export const envConfig: EnvironmentConfiguration = { walletNetworkId: config.networkId, ...config };

const SPECK_PER_DUST = 1_000_000_000_000_000n;
const MIN_DUST = BigInt(process.env['DEPLOY_MIN_DUST'] ?? String(2n * SPECK_PER_DUST));
// The first sync of a new wallet on a public network can take a long time.
export const TIMEOUT_MS = Number(process.env['DEPLOY_TIMEOUT_MS'] ?? (isLocal ? 600_000 : 90 * 60_000));
const POLL_MS = 10_000;
export const OUT_DIR = path.resolve('deployments');

const night = nativeToken().raw;
const nightCoins = (s: FacadeState) => s.unshielded.availableCoins.filter((c) => c.utxo.type === night);

export function fail(message: string): never {
  throw new Error(message);
}

export const errorText = (err: unknown): string => (err instanceof Error ? (err.stack ?? err.message) : String(err));

function walletSecret(): WalletSecret {
  if (isLocal) return { kind: 'seed', value: ALICE_SEED };
  const upper = network.toUpperCase();
  const seed = process.env[`MIDNIGHT_${upper}_SEED`]?.trim();
  const mnemonic = process.env[`MIDNIGHT_${upper}_MNEMONIC`]?.trim();
  const usable = (v?: string) => v !== undefined && v !== '' && !v.startsWith('replace-with');
  if (usable(seed) && usable(mnemonic)) {
    fail(`Set only one of MIDNIGHT_${upper}_SEED and MIDNIGHT_${upper}_MNEMONIC in .env.${network}`);
  }
  if (usable(seed)) {
    if (!/^[0-9a-fA-F]{64}$/.test(seed!)) fail(`MIDNIGHT_${upper}_SEED must be 64 hex characters`);
    return { kind: 'seed', value: seed! };
  }
  if (usable(mnemonic)) return { kind: 'mnemonic', value: mnemonic! };
  return fail(`Set MIDNIGHT_${upper}_SEED or MIDNIGHT_${upper}_MNEMONIC in .env.${network}`);
}

/** The private state store of the deploys on this network. Its password also encrypts the wallet cache. */
export function deployStore(): PrivateStore {
  if (isLocal) return ephemeralStore('deploy-local');
  const password = process.env['MIDNIGHT_DEPLOY_STORE_PASSWORD'] ?? '';
  if (password === '' || password.startsWith('replace-with')) {
    fail(`Set MIDNIGHT_DEPLOY_STORE_PASSWORD in .env.${network}`);
  }
  try {
    validatePassword(password);
  } catch (err) {
    fail(`MIDNIGHT_DEPLOY_STORE_PASSWORD is too weak: ${err instanceof Error ? err.message : String(err)}`);
  }
  return { name: `deploy-${network}`, password };
}

/** SHA-256 of each verifier key in `zkConfigPath`. `requiredProver` must exist (a full compile). */
export function verifierKeyHashes(zkConfigPath: string, requiredProver: string, compileTarget: string): Record<string, string> {
  const dir = path.join(zkConfigPath, 'keys');
  if (!existsSync(path.join(dir, requiredProver))) {
    fail(`No proving keys in ${dir}. Do a full compile: make ${compileTarget}`);
  }
  const out: Record<string, string> = {};
  for (const f of readdirSync(dir).filter((n) => n.endsWith('.verifier')).sort()) {
    out[f] = createHash('sha256').update(readFileSync(path.join(dir, f))).digest('hex');
  }
  return out;
}

export function gitState(): { commit: string; dirty: boolean } {
  const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8' }).trim();
  return { commit: git('rev-parse', 'HEAD'), dirty: git('status', '--porcelain', '--untracked-files=no') !== '' };
}

/**
 * The checks before a deploy: the output file must not exist (DEPLOY_FORCE=1
 * replaces it), and Mainnet needs DEPLOY_CONFIRM_MAINNET=yes and a clean work tree.
 */
export function preflight(outFile: string, what: string): void {
  if (existsSync(outFile) && process.env['DEPLOY_FORCE'] !== '1') {
    fail(`${outFile} exists. ${what} is deployed on ${network} already. To deploy a new one, set DEPLOY_FORCE=1.`);
  }
  if (network === 'mainnet') {
    if (process.env['DEPLOY_CONFIRM_MAINNET'] !== 'yes') {
      fail('A Mainnet deploy uses real NIGHT and cannot be undone. Run: make deploy-contract-mainnet CONFIRM=yes');
    }
    if (gitState().dirty) fail('Commit your changes first: a Mainnet contract must match a commit.');
  }
}

async function registerForDust(w: MidnightWalletProvider): Promise<void> {
  const state = await w.wallet.waitForSyncedState();
  const unregistered = nightCoins(state).filter((c) => c.meta.registeredForDustGeneration === false);
  if (unregistered.length === 0) return;
  const { fee } = await w.wallet.estimateRegistration(unregistered);
  logger.info(`Wait for ${fee} SPECK of generated DUST to pay the DUST registration`);
  await w.wallet.waitForGeneratedDust(unregistered, fee, { timeoutMs: TIMEOUT_MS });
  const recipe = await w.wallet.registerNightUtxosForDustGeneration(
    unregistered,
    w.unshieldedKeystore.getPublicKey(),
    w.unshieldedKeystore.signDataAsync,
  );
  const txId = await w.wallet.submitTransaction(await w.wallet.finalizeRecipe(recipe));
  logger.info(`DUST registration tx ${txId}`);
}

/** A new registration has less DUST than a deploy costs. Wait for MIN_DUST. */
async function waitForDust(w: MidnightWalletProvider): Promise<void> {
  const deadline = Date.now() + TIMEOUT_MS;
  let lastLog = 0;
  for (;;) {
    const s = await w.wallet.waitForSyncedState();
    const balance = s.dust.balance(new Date());
    if (s.dust.availableCoins.length > 0 && balance >= MIN_DUST) return;
    if (Date.now() >= deadline) fail(`DUST balance is ${balance} SPECK, not ${MIN_DUST}, after ${TIMEOUT_MS} ms`);
    if (Date.now() - lastLog >= 30_000) {
      logger.info(`Wait for ${MIN_DUST} SPECK DUST (now ${balance})`);
      lastLog = Date.now();
    }
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
}

/** Saves the wallet state. A failure does not stop the deploy. */
async function saveWallet(w: MidnightWalletProvider, cache: WalletCache | undefined): Promise<void> {
  if (cache === undefined) return;
  try {
    saveWalletSnapshot(logger, cache, await snapshotWallet(w.wallet));
  } catch (err) {
    logger.warn(`Cannot save the wallet state: ${err instanceof Error ? err.message : String(err)}`);
  }
}

export interface DeployWallet {
  wallet: MidnightWalletProvider;
  /** The unshielded (Bech32m) address of the deploy wallet. */
  address: string;
  store: PrivateStore;
}

/**
 * Builds and syncs the deploy wallet (from the wallet cache when it can),
 * checks that it has NIGHT, registers the NIGHT for DUST and waits for DUST.
 * The caller must stop the wallet (`onWallet` gives it before the sync, so
 * that a `finally` can stop it after a failure).
 */
export async function openDeployWallet(onWallet: (w: MidnightWalletProvider) => void): Promise<DeployWallet> {
  const secret = walletSecret();
  const store = deployStore();
  logger.info(`Network ${config.networkId}: indexer ${redactUrl(config.indexer)}, node ${redactUrl(config.node)}`);
  logger.info(`Proof server ${config.proofServer}`);

  const cache =
    isLocal || process.env['DEPLOY_WALLET_CACHE'] === '0' ? undefined : walletCache(network, secret, store.password);
  const snapshot = cache === undefined ? undefined : loadWalletSnapshot(logger, cache);
  const wallet = await buildWallet(logger, envConfig, secret, snapshot);
  onWallet(wallet);
  const address = wallet.unshieldedKeystore.getBech32Address().asString();
  logger.info(`Deploy wallet: ${address}`);
  await wallet.start(false);
  const synced = await syncWallet(logger, wallet.wallet, TIMEOUT_MS);
  await saveWallet(wallet, cache);
  if (nightCoins(synced).length === 0) {
    fail(
      config.faucet
        ? `The wallet has no NIGHT. Get tNIGHT for ${address} from ${config.faucet}, then run again.`
        : `The wallet has no NIGHT. Send NIGHT to ${address}, then run again.`,
    );
  }
  await registerForDust(wallet);
  await waitForDust(wallet);
  await saveWallet(wallet, cache);
  return { wallet, address, store };
}

/** Writes deployments/<file>. The local network writes only with DEPLOY_WRITE_LOCAL=1. */
export function writeDeployment(outFile: string, record: object): void {
  if (isLocal && process.env['DEPLOY_WRITE_LOCAL'] !== '1') return;
  mkdirSync(path.dirname(outFile), { recursive: true });
  writeFileSync(outFile, JSON.stringify(record, null, 2) + '\n');
  logger.info(`Wrote ${path.relative(process.cwd(), outFile)}`);
}

/** The Vercel environment that serves this network: make app-deploy (preview) or make app-deploy-prod (production). */
export const vercelEnvironment = (): string | null =>
  network === 'preview' ? 'preview' : network === 'preprod' ? 'production' : null;
