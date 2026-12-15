// The vaults of the user, in the form that the app shows.
//
// The chain scan (findVaults) gives one entry for each role. When the user
// pays to himself, the same vault comes two times (payee and depositor). This
// module joins them, and calculates the estimated amounts at a time.
import type { Session } from './providers';
import { type ChainVault, releasedAt } from './private-vault-api';
import type { VaultEvent } from '../../../src/private-vault-scan.js';

export type { VaultEvent };
import { bytesToHex } from './common';
import type { Labels } from './vault-labels';

export type Role = 'payee' | 'depositor' | 'both';
export type Status = 'scheduled' | 'active' | 'ended' | 'complete' | 'cancelled' | 'unreadable';

export type VaultView = {
  /** The commitment of the first note (hex). Stable for the life of the vault. */
  id: string;
  role: Role;
  /** The chain entry to use for a claim or a cancel. */
  chain: ChainVault;
  colorHex: string;
  total: bigint;
  start: bigint;
  end: bigint;
  /** The amount that the payee got: the claims, and the payout of a cancel. */
  claimed: bigint;
  /** The amount that a cancel paid back to the depositor (0 if not cancelled). */
  refunded: bigint;
  claims: number;
  /** Created, claims and cancel, in chain order. */
  history: VaultEvent[];
  /** The block time of the create (milliseconds). */
  createdMs: number | undefined;
  open: boolean;
  /** The other party: the coin public key (hex) of the payee or the depositor. */
  counterparty: string;
  /** The vault name from the payer (sealed note format 0x03). Undefined for an older vault. */
  name: string | undefined;
};

/** Joins the entries of the scan by vault, and sorts them: open vaults first, then the newest. */
export function toViews(session: Session, found: ChainVault[]): VaultView[] {
  const byId = new Map<string, VaultView>();
  for (const v of found) {
    const id = bytesToHex(v.commitment);
    const known = byId.get(id);
    if (known) {
      known.role = 'both';
      continue;
    }
    const first = v.note;
    const open = v.state.status === 'open';
    const history = v.state.history;
    const claimed = history.reduce((a, e) => a + e.toPayee, 0n);
    const refunded = history.reduce((a, e) => a + e.toDepositor, 0n);
    const other = v.role === 'payee' ? first.depositor.coinKey.bytes : first.payee.coinKey.bytes;
    byId.set(id, {
      id,
      role: v.role,
      chain: v,
      colorHex: bytesToHex(first.coin.color),
      total: first.total,
      start: first.start,
      end: first.end,
      claimed,
      refunded,
      claims: v.state.claims,
      history,
      createdMs: v.timeMs,
      open,
      counterparty: bytesToHex(other) === session.coinPublicKey.toLowerCase() ? 'you' : bytesToHex(other),
      name: v.name,
    });
  }
  return [...byId.values()].sort((a, b) => Number(b.open) - Number(a.open) || b.chain.height - a.chain.height);
}

/** The name to show: the user's own label, else the vault name from the payer, else undefined. */
export const vaultTitle = (v: VaultView, labels: Labels): string | undefined => labels[v.id] || v.name || undefined;

export const nowClock = (): bigint => BigInt(Math.floor(Date.now() / 1000));

export function statusAt(v: VaultView, now: bigint): Status {
  if (v.chain.state.status === 'unreadable') return 'unreadable';
  if (v.chain.state.status === 'cancelled') return 'cancelled';
  if (v.chain.state.status === 'complete') return 'complete';
  if (now < v.start) return 'scheduled';
  if (now >= v.end) return 'ended';
  return 'active';
}

/** The amount released at `now` (an estimate: the chain uses the time of the block). */
export function releasedNow(v: VaultView, now: bigint): bigint {
  if (v.chain.state.status !== 'open') return v.claimed;
  return releasedAt(v.chain.state.note, now);
}

/** The amount that the payee can take at `now`: released minus claimed. */
export function dueNow(v: VaultView, now: bigint): bigint {
  if (v.chain.state.status !== 'open') return 0n;
  const due = releasedAt(v.chain.state.note, now) - v.chain.state.note.claimed;
  return due > 0n ? due : 0n;
}

/** The split of a cancel at `now`: the payee gets what is due, the depositor gets the rest. */
export function cancelSplit(v: VaultView, now: bigint): { toPayee: bigint; toDepositor: bigint } {
  if (v.chain.state.status !== 'open') return { toPayee: 0n, toDepositor: 0n };
  const n = v.chain.state.note;
  const released = releasedAt(n, now);
  return { toPayee: released - n.claimed, toDepositor: n.total - released };
}

/** The release rate in units per day (rounded down). */
export const perDay = (total: bigint, start: bigint, end: bigint): bigint =>
  end > start ? (total * 86_400n) / (end - start) : total;
