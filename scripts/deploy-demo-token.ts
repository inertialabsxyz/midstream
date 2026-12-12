// Deploys the demo shielded token (contracts/demo-token.compact) to one test
// network and writes the result to deployments/<network>-token.json.
//
//   make deploy-token-preview | deploy-token-preprod
//   make deploy-token NETWORK=local          (a test on the local devnet)
//
// The token is for the test networks only. Any wallet can mint any amount of
// it, so it has no value. The script refuses Mainnet.
//
// The app shows a "Get test tokens" button when VITE_TEST_TOKEN_ADDRESS is set
// for its network (see the commands that the script prints at the end). The
// app calculates the token color from the address.
//
// The setup is the same as for make deploy-contract (scripts/deploy-private-vaults.ts):
// .env.<network> with the wallet secret and MIDNIGHT_DEPLOY_STORE_PASSWORD,
// tNIGHT in the deploy wallet, and the local proof server (make proof-up).
// The contract has no private state; the store password encrypts the wallet cache.
//
// The script refuses to replace deployments/<network>-token.json. To deploy a
// new token, set DEPLOY_FORCE=1. A new token has a new color: the coins of
// the old token stay in the wallets, but the app does not offer them.

import path from 'node:path';
import { deployContract } from '@midnight-ntwrk/midnight-js-contracts';
import { rawTokenType } from '@midnight-ntwrk/midnight-js-protocol/v9';
import type { MidnightWalletProvider } from '../src/wallet.js';
import { buildProviders } from '../src/providers.js';
import { CompiledDemoTokenContract, DEMO_TOKEN_DOMAIN, demoTokenZkConfigPath } from '../contracts/index.js';
import {
  OUT_DIR,
  config,
  errorText,
  fail,
  gitState,
  logger,
  network,
  openDeployWallet,
  preflight,
  vercelEnvironment,
  verifierKeyHashes,
  writeDeployment,
} from './deploy-common.js';

const OUT_FILE = path.join(OUT_DIR, `${network}-token.json`);

/** The same 32 bytes as Compact pad(32, s). */
function pad32(s: string): Uint8Array {
  const utf8 = new TextEncoder().encode(s);
  if (utf8.length > 32) fail(`The domain separator '${s}' has more than 32 bytes`);
  const out = new Uint8Array(32);
  out.set(utf8);
  return out;
}

let wallet: MidnightWalletProvider | undefined;
try {
  if (network === 'mainnet') fail('The demo token is for the test networks only: any wallet can mint it.');
  preflight(OUT_FILE, 'A demo token');
  const verifierKeys = verifierKeyHashes(demoTokenZkConfigPath, 'mint.prover', 'compile-token');
  const git = gitState();
  if (git.dirty) logger.warn('The work tree has changes that are not committed. The deploy will not match a commit.');

  const opened = await openDeployWallet((w) => (wallet = w));
  const providers = buildProviders(opened.wallet, demoTokenZkConfigPath, config, opened.store);
  logger.info('Deploy the demo token contract (the proof can take some minutes)');
  const deployed = await deployContract(providers, {
    compiledContract: CompiledDemoTokenContract,
  } as unknown as Parameters<typeof deployContract>[1]);
  const pub = deployed.deployTxData.public;
  const color = rawTokenType(pad32(DEMO_TOKEN_DOMAIN), pub.contractAddress);

  writeDeployment(OUT_FILE, {
    network: config.networkId,
    contract: 'demo-token',
    contractAddress: pub.contractAddress,
    tokenColor: color,
    domain: DEMO_TOKEN_DOMAIN,
    txId: pub.txId,
    blockHeight: Number(pub.blockHeight),
    deployedAt: new Date().toISOString(),
    deployer: opened.address,
    commit: git.commit,
    dirty: git.dirty,
    verifierKeys,
  });
  console.log(`\nDemo token on ${config.networkId}: ${pub.contractAddress}`);
  console.log(`Token color: ${color}`);
  const env = vercelEnvironment();
  if (env !== null) {
    console.log(`\nSet it in Vercel (${env}), then run make ${env === 'production' ? 'app-deploy-prod' : 'app-deploy'}:`);
    console.log(`  vercel env add VITE_TEST_TOKEN_ADDRESS --environment ${env} --value ${pub.contractAddress} --no-sensitive --yes --force`);
  }
} catch (err) {
  logger.error(`deploy failed: ${errorText(err)}`);
  process.exitCode = 1;
} finally {
  await wallet?.stop().catch((err: unknown) => logger.warn(`stop() failed: ${String(err)}`));
}
