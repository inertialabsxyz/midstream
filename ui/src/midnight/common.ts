// Helpers that the contract API modules share.
import { submitCallTx, deployContract } from '@midnight-ntwrk/midnight-js-contracts';
import { ContractState } from '@midnight-ntwrk/midnight-js-protocol/v9/compact-runtime';
import type { MidnightProviders } from '@midnight-ntwrk/midnight-js-types';

export type AnyProviders = MidnightProviders<string>;
export type CallOptions = Parameters<typeof submitCallTx>[1];
export type DeployOptions = Parameters<typeof deployContract>[1];

/**
 * The time `now` for a claim or a cancel, in seconds. A circuit checks that
 * the block time is not before `now` and is less than maxNowDelay() (600 s)
 * after it. The block comes after the proof (10 to 25 s), so we use a time
 * 30 s before the clock (docs/private-vault/DESIGN.md).
 */
export const nowSeconds = (): bigint => BigInt(Math.floor(Date.now() / 1000)) - 30n;

export const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** A progress message for the user. */
export type Progress = (message: string) => void;

/**
 * Calls a circuit, and does the retry rule of DESIGN.md 11.2 one time:
 * two calls that were built from the same contract state can conflict
 * (midnight-ledger#903). If the transaction ends with FailFallible, or the
 * node rejects it at submission, nothing moved. Then we wait 15 s (the wallet
 * frees its coins), build the call again from the new state and submit it.
 * A different error is not retried.
 */
export async function callWithRetry<T>(call: () => Promise<T>, progress: Progress): Promise<T> {
  try {
    return await call();
  } catch (e) {
    const text = String(e);
    const reason = text.includes("'FailFallible'") ? 'FailFallible' : text.includes('submitTx rejected') ? 'rejected at submission' : undefined;
    if (reason === undefined) throw e;
    progress(`The transaction failed (${reason}). Nothing moved. Wait 15 s, then build it again from the new state.`);
    await sleep(15_000);
    return call();
  }
}

/** The contract state data of `address`, for the generated `ledger()` function. */
export async function contractStateData(providers: AnyProviders, address: string) {
  const read = await providers.publicDataProvider.queryContractState(address);
  if (read === null) throw new Error(`No contract at ${address}`);
  return read.contractState.deserialize({ v9: ContractState }).data;
}

/** Remembers the contract address for each network in localStorage. A contract address is public. */
export const savedAddress = {
  get: (networkId: string, name: string): string | null => localStorage.getItem(`linear-pay:${networkId}:${name}`),
  set: (networkId: string, name: string, address: string | null) => {
    const key = `linear-pay:${networkId}:${name}`;
    if (address) localStorage.setItem(key, address);
    else localStorage.removeItem(key);
  },
};

export const hexToBytes = (hex: string): Uint8Array => {
  const h = hex.replace(/^0x/, '');
  if (h.length % 2 !== 0 || /[^0-9a-fA-F]/.test(h)) throw new Error('Not a hex string');
  const out = new Uint8Array(h.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(h.slice(2 * i, 2 * i + 2), 16);
  return out;
};
export const bytesToHex = (b: Uint8Array): string => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');

/** 1 NIGHT = 10^6 STAR. */
export const STAR_PER_NIGHT = 1_000_000n;

/** Parses a decimal amount ("12.5") into the smallest unit with `decimals` places. */
export function parseAmount(text: string, decimals: number): bigint {
  const t = text.trim();
  if (!/^\d+(\.\d+)?$/.test(t)) throw new Error('Type an amount, for example 12.5');
  const [whole, frac = ''] = t.split('.');
  if (frac.length > decimals) throw new Error(`An amount has not more than ${decimals} decimal places`);
  return BigInt(whole!) * 10n ** BigInt(decimals) + BigInt(frac.padEnd(decimals, '0') || '0');
}

export function formatAmount(v: bigint, decimals: number): string {
  if (decimals === 0) return v.toString();
  const s = v.toString().padStart(decimals + 1, '0');
  const frac = s.slice(-decimals).replace(/0+$/, '');
  return frac ? `${s.slice(0, -decimals)}.${frac}` : s.slice(0, -decimals);
}

/** A local date and time text ("2026-12-10T14:30") as Unix seconds. */
export const toUnixSeconds = (local: string): bigint => {
  const ms = new Date(local).getTime();
  if (Number.isNaN(ms)) throw new Error('Type a date and a time');
  return BigInt(Math.floor(ms / 1000));
};

export const formatTime = (s: bigint): string => new Date(Number(s) * 1000).toLocaleString();
