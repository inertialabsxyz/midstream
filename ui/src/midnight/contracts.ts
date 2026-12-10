// The compiled contracts for the browser.
//
// contracts/index.ts cannot be used here: it imports node:path to make the
// zkConfigPath for NodeZkConfigProvider. This file imports the generated
// contract JS (plain ESM) and the witnesses directly. In the browser,
// midnight-js gets the keys and the ZKIR from providers.zkConfigProvider
// (FetchZkConfigProvider), not from the withCompiledFileAssets path. The type
// requires that path, so we give the served path.
import { CompiledContract } from '@midnight-ntwrk/midnight-js-protocol/v9/compact-js';
import { Contract as VaultsContract } from '../../../contracts/managed/vaults/contract/index.js';
import { Contract as PrivateVaultsContract } from '../../../contracts/managed/private-vaults/contract/index.js';
import { Contract as DemoTokenContract } from '../../../contracts/managed/demo-token/contract/index.js';
import { witnesses } from '../../../contracts/witnesses.js';
import { privateVaultsWitnesses } from '../../../contracts/private-vaults-witnesses.js';

/** The served path of the ZK files of each contract (vite.config.ts publicDir). */
export const ZK_PATH = {
  vaults: 'vaults',
  privateVaults: 'private-vaults',
  demoToken: 'demo-token',
} as const;

export const CompiledVaults = CompiledContract.make('VaultsContract', VaultsContract).pipe(
  CompiledContract.withWitnesses(witnesses),
  CompiledContract.withCompiledFileAssets(ZK_PATH.vaults),
);

export const CompiledPrivateVaults = CompiledContract.make('PrivateVaultsContract', PrivateVaultsContract).pipe(
  CompiledContract.withWitnesses(privateVaultsWitnesses),
  CompiledContract.withCompiledFileAssets(ZK_PATH.privateVaults),
);

export const CompiledDemoToken = CompiledContract.make('DemoTokenContract', DemoTokenContract).pipe(
  CompiledContract.withVacantWitnesses,
  CompiledContract.withCompiledFileAssets(ZK_PATH.demoToken),
);

/** The private state ids. Each contract has its own private state store. */
export const PRIVATE_STATE_ID = {
  vaults: 'vaultsDepositor',
  privateVaults: 'privateVaultsParty',
  demoToken: 'demoToken',
} as const;

/** The domain separator that demo-token.compact mints with (contracts/index.ts). */
export const DEMO_TOKEN_DOMAIN = 'linear-pay:demo-token:';
