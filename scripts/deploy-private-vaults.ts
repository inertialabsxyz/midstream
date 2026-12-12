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
// Wallet sync: the first sync of a new wallet reads the full chain history and
// can take a long time. After a sync, the script saves the wallet state,
// encrypted with MIDNIGHT_DEPLOY_STORE_PASSWORD, in midnight-level-db/wallet-cache/.
// The next run syncs only the new blocks. To sync from the start, set
// DEPLOY_WALLET_CACHE=0 or delete that file. The local network has no cache.
// The shared steps are in scripts/deploy-common.ts.
//
// The script refuses to replace deployments/<network>.json. To deploy a new
// contract, set DEPLOY_FORCE=1.
//
// Mainnet: the script also requires DEPLOY_CONFIRM_MAINNET=yes and a work
// tree with no changes that are not committed.

import path from 'node:path';
import { deployContract } from '@midnight-ntwrk/midnight-js-contracts';
import type { MidnightWalletProvider } from '../src/wallet.js';
import { buildProviders } from '../src/providers.js';
import {
  CompiledPrivateVaultsContract,
  createPrivateVaultsPrivateState,
  privateVaultsZkConfigPath,
} from '../contracts/index.js';
import {
  OUT_DIR,
  config,
  errorText,
  gitState,
  isLocal,
  logger,
  network,
  openDeployWallet,
  preflight,
  vercelEnvironment,
  verifierKeyHashes,
  writeDeployment,
} from './deploy-common.js';

const PRIVATE_STATE_ID = 'privateVaultsDeployer';
const OUT_FILE = path.join(OUT_DIR, `${network}.json`);

let wallet: MidnightWalletProvider | undefined;
try {
  preflight(OUT_FILE, 'A private vault contract');
  if (network === 'mainnet') logger.warn('MAINNET deploy. Open items before Mainnet: docs/AUDIT.md section 6.');
  const verifierKeys = verifierKeyHashes(privateVaultsZkConfigPath, 'claim.prover', 'compile-private');
  const git = gitState();
  if (git.dirty) logger.warn('The work tree has changes that are not committed. The deploy will not match a commit.');

  const opened = await openDeployWallet((w) => (wallet = w));
  const { address, store } = opened;

  const providers = buildProviders(opened.wallet, privateVaultsZkConfigPath, config, store);
  logger.info('Deploy the private vault contract (the proof can take some minutes)');
  const deployed = await deployContract(providers, {
    compiledContract: CompiledPrivateVaultsContract,
    privateStateId: PRIVATE_STATE_ID,
    initialPrivateState: createPrivateVaultsPrivateState(),
  } as unknown as Parameters<typeof deployContract>[1]);
  const pub = deployed.deployTxData.public;

  writeDeployment(OUT_FILE, {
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
  });
  console.log(`\nPrivate vault contract on ${config.networkId}: ${pub.contractAddress}`);
  const env = vercelEnvironment();
  if (env !== null) {
    console.log(`\nSet it in Vercel (${env}), then run make ${env === 'production' ? 'app-deploy-prod' : 'app-deploy'}:`);
    console.log(`  vercel env add VITE_NETWORK_ID --environment ${env} --value ${config.networkId} --no-sensitive --yes --force`);
    console.log(`  vercel env add VITE_CONTRACT_ADDRESS --environment ${env} --value ${pub.contractAddress} --no-sensitive --yes --force`);
  }
} catch (err) {
  logger.error(`deploy failed: ${errorText(err)}`);
  process.exitCode = 1;
} finally {
  await wallet?.stop().catch((err: unknown) => logger.warn(`stop() failed: ${String(err)}`));
}
