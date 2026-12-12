// Deploys the private vault contract (contracts/private-vaults.compact) to one
// network and writes the result to deployments/<network>.json.
//
//   make deploy-contract-preview | deploy-contract-preprod | deploy-contract-mainnet CONFIRM=yes
//   make deploy-contract NETWORK=local       (a test on the local devnet)
//
// Before you run it (preview or preprod):
//   1. Copy .env.<network>.example to .env.<network> and set:
//      - MIDNIGHT_<NETWORK>_SEED (64 hex characters) or MIDNIGHT_<NETWORK>_MNEMONIC
//      - MIDNIGHT_DEPLOY_STORE_PASSWORD
//      - preprod and mainnet: BLOCKFROST_PROJECT_ID (a token for that network)
//   2. Get tNIGHT for the wallet address from the faucet (Mainnet: real NIGHT). The script prints the
//      address. If the NIGHT is not registered for DUST, the script registers it.
//   3. Start the local proof server: make proof-up. It gets all witnesses, so
//      never use a remote one.
//
// The contract has no constructor arguments. The deploy makes a maintenance
// key (it can change the circuits of the contract). The key is kept,
// encrypted with MIDNIGHT_DEPLOY_STORE_PASSWORD, in the private state store
// "deploy-<network>" (midnight-level-db/). Back up that folder and keep the
// password. The maintenance key can replace the circuits, so it can take the
// funds in the vaults: on Mainnet, this needs a decision (see docs/AUDIT.md).
//
// The JSON file also has the git commit and a SHA-256 of each verifier key.
// The Vercel app (make app-deploy) must serve keys from the same compile.
//
// The script refuses to replace deployments/<network>.json. To deploy a new
// contract, set DEPLOY_FORCE=1.
//
// Mainnet: the script also requires DEPLOY_CONFIRM_MAINNET=yes and a work
// tree with no changes that are not committed.

import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import pino from 'pino';
import { loadEnv } from 'vite';
import { WebSocket } from 'ws';
import { deployContract } from '@midnight-ntwrk/midnight-js-contracts';
import { nativeToken } from '@midnight-ntwrk/midnight-js-protocol/v9';
import { validatePassword } from '@midnight-ntwrk/midnight-js-utils';
import type { EnvironmentConfiguration } from '@midnight-ntwrk/testkit-js';
import type { FacadeState } from '@midnightntwrk/wallet-sdk-facade';
import { getConfig, redactUrl } from '../src/config.js';
import { buildWallet, syncWallet, type MidnightWalletProvider, type WalletSecret } from '../src/wallet.js';
import { buildProviders, ephemeralStore, type PrivateStore } from '../src/providers.js';
import {
  CompiledPrivateVaultsContract,
  createPrivateVaultsPrivateState,
  privateVaultsZkConfigPath,
} from '../contracts/index.js';
import { ALICE_SEED } from '../src/test/wallets.js';

// @ts-expect-error WebSocket global assignment for apollo
globalThis.WebSocket = WebSocket;

const logger = pino({
  level: process.env['LOG_LEVEL'] ?? 'info',
  transport: { target: 'pino-pretty' },
});

const network = process.env['MIDNIGHT_NETWORK'] ?? 'local';
const isLocal = network === 'local';

// Values from .env.<network>. A value in the shell is not replaced.
if (!isLocal) {
  for (const [k, v] of Object.entries(loadEnv(network, process.cwd(), ''))) {
    if (process.env[k] === undefined) process.env[k] = v;
  }
}

const config = getConfig();
const envConfig: EnvironmentConfiguration = { walletNetworkId: config.networkId, ...config };

const SPECK_PER_DUST = 1_000_000_000_000_000n;
const MIN_DUST = BigInt(process.env['DEPLOY_MIN_DUST'] ?? String(2n * SPECK_PER_DUST));
// The first sync of a new wallet on a public network can take a long time.
const TIMEOUT_MS = Number(process.env['DEPLOY_TIMEOUT_MS'] ?? (isLocal ? 600_000 : 90 * 60_000));
const POLL_MS = 10_000;
const PRIVATE_STATE_ID = 'privateVaultsDeployer';
const OUT_DIR = path.resolve('deployments');
const OUT_FILE = path.join(OUT_DIR, `${network}.json`);

const night = nativeToken().raw;
const nightCoins = (s: FacadeState) => s.unshielded.availableCoins.filter((c) => c.utxo.type === night);

function fail(message: string): never {
  throw new Error(message);
}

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

function deployStore(): PrivateStore {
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

/** SHA-256 of each verifier key: the site must serve keys from this compile. */
function verifierKeyHashes(): Record<string, string> {
  const dir = path.join(privateVaultsZkConfigPath, 'keys');
  if (!existsSync(path.join(dir, 'claim.prover'))) {
    fail(`No proving keys in ${dir}. Do a full compile: make compile-private`);
  }
  const out: Record<string, string> = {};
  for (const f of readdirSync(dir).filter((n) => n.endsWith('.verifier')).sort()) {
    out[f] = createHash('sha256').update(readFileSync(path.join(dir, f))).digest('hex');
  }
  return out;
}

function gitState(): { commit: string; dirty: boolean } {
  const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8' }).trim();
  return { commit: git('rev-parse', 'HEAD'), dirty: git('status', '--porcelain', '--untracked-files=no') !== '' };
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

let wallet: MidnightWalletProvider | undefined;
try {
  if (existsSync(OUT_FILE) && process.env['DEPLOY_FORCE'] !== '1') {
    fail(`${OUT_FILE} exists. A contract is deployed on ${network} already. To deploy a new one, set DEPLOY_FORCE=1.`);
  }
  if (network === 'mainnet') {
    if (process.env['DEPLOY_CONFIRM_MAINNET'] !== 'yes') {
      fail('A Mainnet deploy uses real NIGHT and cannot be undone. Run: make deploy-contract-mainnet CONFIRM=yes');
    }
    if (gitState().dirty) fail('Commit your changes first: a Mainnet contract must match a commit.');
    logger.warn('MAINNET deploy. Open items before Mainnet: docs/AUDIT.md section 6.');
  }
  const secret = walletSecret();
  const store = deployStore();
  const verifierKeys = verifierKeyHashes();
  const git = gitState();
  if (git.dirty) logger.warn('The work tree has changes that are not committed. The deploy will not match a commit.');

  logger.info(`Network ${config.networkId}: indexer ${redactUrl(config.indexer)}, node ${redactUrl(config.node)}`);
  logger.info(`Proof server ${config.proofServer}`);

  wallet = await buildWallet(logger, envConfig, secret);
  const address = wallet.unshieldedKeystore.getBech32Address().asString();
  logger.info(`Deploy wallet: ${address}`);
  await wallet.start(false);
  const synced = await syncWallet(logger, wallet.wallet, TIMEOUT_MS);
  if (nightCoins(synced).length === 0) {
    fail(
      config.faucet
        ? `The wallet has no NIGHT. Get tNIGHT for ${address} from ${config.faucet}, then run again.`
        : `The wallet has no NIGHT. Send NIGHT to ${address}, then run again.`,
    );
  }
  await registerForDust(wallet);
  await waitForDust(wallet);

  const providers = buildProviders(wallet, privateVaultsZkConfigPath, config, store);
  logger.info('Deploy the private vault contract (the proof can take some minutes)');
  const deployed = await deployContract(providers, {
    compiledContract: CompiledPrivateVaultsContract,
    privateStateId: PRIVATE_STATE_ID,
    initialPrivateState: createPrivateVaultsPrivateState(),
  } as unknown as Parameters<typeof deployContract>[1]);
  const pub = deployed.deployTxData.public;

  const record = {
    network: config.networkId,
    contract: 'private-vaults',
    contractAddress: pub.contractAddress,
    txId: pub.txId,
    blockHeight: Number(pub.blockHeight),
    deployedAt: new Date().toISOString(),
    deployer: address,
    commit: git.commit,
    dirty: git.dirty,
    privateStateStore: isLocal ? null : store.name,
    verifierKeys,
  };
  if (!isLocal || process.env['DEPLOY_WRITE_LOCAL'] === '1') {
    mkdirSync(OUT_DIR, { recursive: true });
    writeFileSync(OUT_FILE, JSON.stringify(record, null, 2) + '\n');
    logger.info(`Wrote ${path.relative(process.cwd(), OUT_FILE)}`);
  }
  console.log(`\nPrivate vault contract on ${config.networkId}: ${pub.contractAddress}`);
  if (network === 'preview' || network === 'preprod') {
    console.log(`Set it in Vercel: vercel env add VITE_CONTRACT_ADDRESS ${network === 'preprod' ? 'production' : 'preview'}`);
  }
} catch (err) {
  logger.error(`deploy failed: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`);
  process.exitCode = 1;
} finally {
  await wallet?.stop().catch((err: unknown) => logger.warn(`stop() failed: ${String(err)}`));
}
