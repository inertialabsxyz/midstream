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
export { witnesses, createVaultsPrivateState, type VaultsPrivateState } from './witnesses.js';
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
