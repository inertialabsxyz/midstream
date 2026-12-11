// The private vault (contracts/private-vaults.compact): the same calls as
// src/test/private-vaults.test.ts, with the browser providers.
//
// A vault is a note. The browser finds the vaults of the user from the chain
// only (src/private-vault-scan.ts) with the note key (note-key.ts). Before a
// claim or a cancel, it puts the current note and the mt_index of its coin in
// the private state, because the witnesses read them from there.
import { deployContract, submitCallTx } from '@midnight-ntwrk/midnight-js-contracts';
import { createShieldedCoinInfo } from '@midnight-ntwrk/midnight-js-protocol/v9';
import { encodeShieldedCoinInfo } from '@midnight-ntwrk/midnight-js-protocol/v9/compact-runtime';
import type { Note } from '../../../contracts/managed/private-vaults/contract/index.js';
import {
  type EncryptionKeys,
  type ZswapKeys,
  decodePaymentAddress,
  encodePaymentAddress,
  payoutEncKeyMappings,
  sealNote,
} from '../../../contracts/private-vaults-delivery.js';
import { createPrivateVaultsPrivateState, random32 } from '../../../contracts/private-vaults-witnesses.js';
import { releasedAt } from '../../../contracts/private-vaults-tracking.js';
import { type ChainVault, findVaultsOnChain } from '../../../src/private-vault-scan.js';
import { CompiledPrivateVaults, PRIVATE_STATE_ID } from './contracts';
import {
  type AnyProviders,
  type CallOptions,
  type DeployOptions,
  type Progress,
  bytesToHex,
  callWithRetry,
  contractStateData,
  hexToBytes,
  nowSeconds,
} from './common';
import type { Session } from './providers';

const ID = PRIVATE_STATE_ID.privateVaults;
export type { ChainVault };
export { releasedAt };

/** The private payment address of the user (long form, with the Zswap key). Give it to a depositor. */
export const myPaymentAddress = (s: Session, keys: EncryptionKeys): string =>
  encodePaymentAddress({ coinKey: hexToBytes(s.coinPublicKey), encKey: keys.publicKey, zswapEncKey: hexToBytes(s.encryptionPublicKey) });

export async function deployPrivateVaults(providers: AnyProviders): Promise<string> {
  const deployed = await deployContract(providers, {
    compiledContract: CompiledPrivateVaults,
    privateStateId: ID,
    initialPrivateState: createPrivateVaultsPrivateState(),
  } as unknown as DeployOptions);
  return deployed.deployTxData.public.contractAddress;
}

/** A call needs a private state, also when the circuit does not read it (createVault). */
export async function joinPrivateVaults(providers: AnyProviders, address: string): Promise<void> {
  await contractStateData(providers, address);
  const store = providers.privateStateProvider.forContract(address);
  if ((await store.get(ID)) === null) await store.set(ID, createPrivateVaultsPrivateState());
}

export async function createVault(
  s: Session,
  providers: AnyProviders,
  address: string,
  keys: EncryptionKeys,
  v: { payeeAddress: string; colorHex: string; amount: bigint; start: bigint; end: bigint },
  progress: Progress,
): Promise<{ txId: string; note: Note }> {
  const payee = decodePaymentAddress(v.payeeAddress.trim());
  if (payee.zswapEncKey === undefined) {
    throw new Error('This is a short payment address. The browser needs the long form (with the Zswap key) to cancel a vault.');
  }
  if (v.amount <= 0n) throw new Error('The amount must be greater than zero');
  if (v.end <= v.start) throw new Error('The end time must be after the start time');
  // The coin argument is a NEW coin for the contract, with a random nonce.
  // The wallet pays for it from its own coins (plan.md fact 13).
  const note: Note = {
    coin: encodeShieldedCoinInfo(createShieldedCoinInfo(v.colorHex, v.amount)),
    total: v.amount,
    claimed: 0n,
    start: v.start,
    end: v.end,
    payee: { coinKey: { bytes: payee.coinKey }, encKey: payee.encKey },
    depositor: { coinKey: { bytes: hexToBytes(s.coinPublicKey) }, encKey: keys.publicKey },
    rho: random32(),
    salt: random32(),
  };
  const zswapKeys: ZswapKeys = { payee: payee.zswapEncKey, depositor: hexToBytes(s.encryptionPublicKey) };
  const sealed = sealNote(note, address, zswapKeys);
  const res = await callWithRetry(
    () =>
      submitCallTx(providers, {
        compiledContract: CompiledPrivateVaults,
        contractAddress: address,
        privateStateId: ID,
        circuitId: 'createVault',
        args: [note, sealed],
      } as unknown as CallOptions),
    progress,
  );
  return { txId: res.public.txId, note };
}

/**
 * Finds the vaults of the user from the chain, and follows each to its current
 * note. A vault is the user's only if it has both keys of the user (the note
 * key and the wallet coin key) in one role. A vault in which the user is the
 * payee must hold a token in `acceptedColorsHex` (docs/AUDIT.md, LP-03). The
 * sealed note must give the wallet's own Zswap key, so that a payout by the
 * other party reaches this wallet (LP-04).
 */
export const findVaults = (
  s: Session,
  providers: AnyProviders,
  address: string,
  keys: EncryptionKeys,
  acceptedColorsHex: readonly string[],
): Promise<ChainVault[]> =>
  findVaultsOnChain(providers.publicDataProvider, s.indexerWsUri, address, {
    keys,
    coinKey: hexToBytes(s.coinPublicKey),
    acceptedColors: acceptedColorsHex.map(hexToBytes),
    zswapEncKey: hexToBytes(s.encryptionPublicKey),
  });

/**
 * The encryption key of each coin public key that can get a payout
 * (additionalCoinEncPublicKeyMappings, plan.md fact 18). The keys of the
 * parties come from the sealed note (format 0x02). For our own coin key,
 * always the wallet key: a key in the note never replaces it (LP-04).
 */
const encMappings = (s: Session, v: ChainVault, note: Note): Map<string, string> =>
  payoutEncKeyMappings(note, v.zswapKeys, { coinKey: hexToBytes(s.coinPublicKey), zswapEncKey: hexToBytes(s.encryptionPublicKey) });

/** True if a payout of this call goes to a party whose Zswap key we do not have. */
export function missingZswapKey(s: Session, v: ChainVault, circuit: 'claim' | 'cancel'): boolean {
  if (v.zswapKeys || v.state.status !== 'open') return false;
  const note = v.state.note;
  const me = s.coinPublicKey.toLowerCase();
  const payee = bytesToHex(note.payee.coinKey.bytes);
  const depositor = bytesToHex(note.depositor.coinKey.bytes);
  return circuit === 'claim' ? payee !== me : payee !== me || depositor !== me;
}

async function spend(
  s: Session,
  providers: AnyProviders,
  address: string,
  v: ChainVault,
  circuitId: 'claim' | 'cancel',
  progress: Progress,
): Promise<{ txId: string }> {
  if (v.state.status !== 'open') throw new Error(`The vault is ${v.state.status}`);
  if (missingZswapKey(s, v, circuitId)) {
    throw new Error('The note of this vault has no Zswap keys (format 0x01). The browser cannot make the payout to the other party.');
  }
  const { note, coinIndex } = v.state;
  // The witnesses noteOpening and coinIndex read the private state.
  await providers.privateStateProvider.forContract(address).set(ID, createPrivateVaultsPrivateState(note, coinIndex));
  const res = await callWithRetry(
    () =>
      submitCallTx(providers, {
        compiledContract: CompiledPrivateVaults,
        contractAddress: address,
        privateStateId: ID,
        circuitId,
        args: [nowSeconds()],
        additionalCoinEncPublicKeyMappings: encMappings(s, v, note),
      } as unknown as CallOptions),
    progress,
  );
  return { txId: res.public.txId };
}

export const claim = (s: Session, providers: AnyProviders, address: string, v: ChainVault, progress: Progress) =>
  spend(s, providers, address, v, 'claim', progress);

export const cancel = (s: Session, providers: AnyProviders, address: string, v: ChainVault, progress: Progress) =>
  spend(s, providers, address, v, 'cancel', progress);
