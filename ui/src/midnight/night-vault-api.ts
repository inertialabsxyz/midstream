// The NIGHT vault (contracts/vaults.compact): the same calls as
// src/test/vaults.test.ts, with the browser providers.
//
// All data of a vault is public. The private state of this browser holds the
// secret key of the depositor. Only that key can cancel the vaults that this
// browser created.
//
// The key comes from the note key of the private vault (vaultsSecretKeyFrom),
// so the recovery key file of the note key also recovers it. A key that only
// the browser store holds is lost with the store.
import { deployContract, submitCallTx } from '@midnight-ntwrk/midnight-js-contracts';
import { MidnightBech32m, UnshieldedAddress } from '@midnightntwrk/wallet-sdk-address-format';
import { ledger, pureCircuits, type Vault } from '../../../contracts/managed/vaults/contract/index.js';
import { createVaultsPrivateState, vaultsSecretKeyFrom, type VaultsPrivateState } from '../../../contracts/witnesses.js';
import { CompiledVaults, PRIVATE_STATE_ID } from './contracts';
import {
  type AnyProviders,
  type CallOptions,
  type DeployOptions,
  type Progress,
  callWithRetry,
  contractStateData,
  nowSeconds,
} from './common';

const ID = PRIVATE_STATE_ID.vaults;

/** A UserAddress argument from a Bech32m unshielded address (mn_addr_…). */
export function userAddress(bech32: string, networkId: string): { bytes: Uint8Array } {
  const decoded = UnshieldedAddress.codec.decode(networkId, MidnightBech32m.parse(bech32.trim()));
  return { bytes: new Uint8Array(decoded.data) };
}

/** The depositor private state that the root secret (the note key) gives. */
const derivedState = (root: Uint8Array): VaultsPrivateState => createVaultsPrivateState(vaultsSecretKeyFrom(root));

export async function deployVaults(providers: AnyProviders, root: Uint8Array): Promise<string> {
  const deployed = await deployContract(providers, {
    compiledContract: CompiledVaults,
    privateStateId: ID,
    initialPrivateState: derivedState(root),
  } as unknown as DeployOptions);
  return deployed.deployTxData.public.contractAddress;
}

/**
 * Makes sure that this browser has a private state for the contract. It does
 * not replace a private state that exists: that holds the depositor key of
 * the vaults that this browser created. A new private state gets the key from
 * the root secret.
 */
export async function joinVaults(providers: AnyProviders, address: string, root: Uint8Array): Promise<void> {
  await contractStateData(providers, address);
  const store = providers.privateStateProvider.forContract(address);
  if ((await store.get(ID)) === null) await store.set(ID, derivedState(root));
}

/**
 * True if the depositor key of this browser for the contract is the key that
 * the root secret gives. False for a random key from an older version of this
 * tool: the recovery key file does not recover it.
 */
export async function depositorKeyIsRecoverable(providers: AnyProviders, address: string, root: Uint8Array): Promise<boolean> {
  const ps = (await providers.privateStateProvider.forContract(address).get(ID)) as VaultsPrivateState | null;
  const derived = vaultsSecretKeyFrom(root);
  return ps !== null && ps.secretKey.length === derived.length && ps.secretKey.every((x, i) => x === derived[i]);
}

export type NightVault = { id: bigint; vault: Vault; mine: boolean };

/** All vaults of the contract. `mine`: this browser has the depositor key. */
export async function readVaults(providers: AnyProviders, address: string): Promise<NightVault[]> {
  const state = ledger(await contractStateData(providers, address));
  const ps = (await providers.privateStateProvider.forContract(address).get(ID)) as VaultsPrivateState | null;
  const eq = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((x, i) => x === b[i]);
  const out: NightVault[] = [];
  for (const [id, vault] of state.vaults) {
    out.push({ id, vault, mine: ps !== null && eq(pureCircuits.depositorKey(id, ps.secretKey), vault.depositor) });
  }
  return out.sort((a, b) => Number(a.id - b.id));
}

const call = (providers: AnyProviders, address: string, circuitId: 'createVault' | 'claim' | 'cancel', args: unknown[]) =>
  submitCallTx(providers, {
    compiledContract: CompiledVaults,
    contractAddress: address,
    privateStateId: ID,
    circuitId,
    args,
  } as unknown as CallOptions);

export async function createVault(
  providers: AnyProviders,
  address: string,
  v: { payee: { bytes: Uint8Array }; refundTo: { bytes: Uint8Array }; amount: bigint; start: bigint; end: bigint },
  progress: Progress,
): Promise<{ id: bigint; txId: string }> {
  // The same gates as createVault in contracts/vaults.compact. Here they stop
  // a call that would fail, before the proof starts.
  if (v.amount < pureCircuits.minVaultTotal()) throw new Error('The amount must be 1 NIGHT or more');
  if (v.end <= v.start) throw new Error('The end time must be after the start time');
  if (v.end > nowSeconds() + pureCircuits.maxVaultLength()) throw new Error('The end time is too far in the future (10 years at most)');
  const res = await callWithRetry(() => call(providers, address, 'createVault', [v.payee, v.refundTo, v.amount, v.start, v.end]), progress);
  return { id: res.private.result as bigint, txId: res.public.txId };
}

export async function claim(providers: AnyProviders, address: string, id: bigint, progress: Progress) {
  const res = await callWithRetry(() => call(providers, address, 'claim', [id, nowSeconds()]), progress);
  return { paid: res.private.result as bigint, txId: res.public.txId };
}

export async function cancel(providers: AnyProviders, address: string, id: bigint, progress: Progress) {
  const res = await callWithRetry(() => call(providers, address, 'cancel', [id, nowSeconds()]), progress);
  return { txId: res.public.txId };
}

/** The amount that is released at time t (the circuit releasedAt, rounded down). */
export const releasedAt = (v: Vault, t: bigint): bigint =>
  t <= v.start ? 0n : t >= v.end ? v.total : (v.total * (t - v.start)) / (v.end - v.start);
