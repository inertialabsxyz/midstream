import { CompiledContract } from '@midnight-ntwrk/midnight-js-protocol/v9/compact-js';
import path from 'node:path';

export {
  Contract,
  ledger,
  pureCircuits,
  type Ledger,
  type ImpureCircuits,
  type PureCircuits,
  type Vault,
} from './managed/vaults/contract/index.js';
export { witnesses, createVaultsPrivateState, vaultsSecretKeyFrom, MIN_ROOT_SIZE, type VaultsPrivateState } from './witnesses.js';
import { witnesses } from './witnesses.js';
import { Contract } from './managed/vaults/contract';

const currentDir = path.resolve(new URL(import.meta.url).pathname, '..');
export const zkConfigPath = path.resolve(currentDir, 'managed', 'vaults');

export const CompiledVaultsContract = CompiledContract.make(
  'VaultsContract',
  Contract,
).pipe(
  CompiledContract.withWitnesses(witnesses),
  CompiledContract.withCompiledFileAssets(zkConfigPath),
);

// The demo shielded token for the private vault tests (contracts/demo-token.compact).
// It has no witnesses.
export {
  Contract as DemoTokenContract,
  ledger as demoTokenLedger,
  type Ledger as DemoTokenLedger,
} from './managed/demo-token/contract/index.js';
import { Contract as DemoTokenContractClass } from './managed/demo-token/contract/index.js';

export const demoTokenZkConfigPath = path.resolve(currentDir, 'managed', 'demo-token');

/** The domain separator that demo-token.compact mints with (without padding). */
export const DEMO_TOKEN_DOMAIN = 'midstream:demo-token:';

export const CompiledDemoTokenContract = CompiledContract.make(
  'DemoTokenContract',
  DemoTokenContractClass,
).pipe(
  CompiledContract.withVacantWitnesses,
  CompiledContract.withCompiledFileAssets(demoTokenZkConfigPath),
);

// The private timed vault (contracts/private-vaults.compact).
export {
  Contract as PrivateVaultsContract,
  ledger as privateVaultsLedger,
  pureCircuits as privateVaultsPureCircuits,
  type Ledger as PrivateVaultsLedger,
  type Note,
  type Party,
} from './managed/private-vaults/contract/index.js';
export {
  privateVaultsWitnesses,
  createPrivateVaultsPrivateState,
  random32,
  type PrivateVaultsPrivateState,
} from './private-vaults-witnesses.js';
import { Contract as PrivateVaultsContractClass } from './managed/private-vaults/contract/index.js';
import { privateVaultsWitnesses } from './private-vaults-witnesses.js';

export const privateVaultsZkConfigPath = path.resolve(currentDir, 'managed', 'private-vaults');

export const CompiledPrivateVaultsContract = CompiledContract.make(
  'PrivateVaultsContract',
  PrivateVaultsContractClass,
).pipe(
  CompiledContract.withWitnesses(privateVaultsWitnesses),
  CompiledContract.withCompiledFileAssets(privateVaultsZkConfigPath),
);

// Delivery of the note to the payee (Phase 5).
export * from './private-vaults-delivery.js';

// Note tracking without messages (Phase 6).
export * from './private-vaults-tracking.js';
