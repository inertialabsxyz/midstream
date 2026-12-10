// The compiled private vault contract for the browser.
//
// contracts/index.ts cannot be used here: it imports node:path. This file
// imports the generated contract JS and the witnesses directly. In the
// browser, midnight-js gets the keys and the ZKIR from the zkConfigProvider
// (FetchZkConfigProvider). The type requires a path for the compiled files,
// so we give the served path.
import { CompiledContract } from '@midnight-ntwrk/midnight-js-protocol/v9/compact-js';
import { Contract as PrivateVaultsContract } from '../../../contracts/managed/private-vaults/contract/index.js';
import { privateVaultsWitnesses } from '../../../contracts/private-vaults-witnesses.js';

/** The served path of the ZK files (vite.config.ts publicDir). */
export const ZK_PATH = 'private-vaults';

export const CompiledPrivateVaults = CompiledContract.make('PrivateVaultsContract', PrivateVaultsContract).pipe(
  CompiledContract.withWitnesses(privateVaultsWitnesses),
  CompiledContract.withCompiledFileAssets(ZK_PATH),
);

/** The private state id of the private vault contract. */
export const PRIVATE_STATE_ID = 'privateVaultsParty';
