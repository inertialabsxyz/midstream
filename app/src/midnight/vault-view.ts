// The vaults of the user, in the form that the app shows.
//
// The chain scan (findVaults) gives one entry for each role. When the user
// pays to himself, the same vault comes two times (payee and depositor). This
// module joins them, and calculates the estimated amounts at a time.
import type { Session } from './providers';
import { type ChainVault, releasedAt } from './private-vault-api';
import { bytesToHex } from './common';

export type Role = 'payee' | 'depositor' | 'both';
export type Status = 'scheduled' | 'active' | 'ended' | 'complete' | 'cancelled';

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
  /** The amount that the payee has already taken. Unknown after a cancel. */
  claimed: bigint | undefined;
  claims: number;
  open: boolean;
  /** The other party: the coin public key (hex) of the payee or the depositor. */
  counterparty: string;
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
    const claimed =
      v.state.status === 'open' ? v.state.note.claimed : v.state.status === 'complete' ? first.total : undefined;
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
      claims: v.state.claims,
      open,
      counterparty: bytesToHex(other) === session.coinPublicKey.toLowerCase() ? 'you' : bytesToHex(other),
    });
  }
  return [...byId.values()].sort((a, b) => Number(b.open) - Number(a.open) || b.chain.height - a.chain.height);
}

export const nowClock = (): bigint => BigInt(Math.floor(Date.now() / 1000));

export function statusAt(v: VaultView, now: bigint): Status {
  if (v.chain.state.status === 'cancelled') return 'cancelled';
  if (v.chain.state.status === 'complete') return 'complete';
  if (now < v.start) return 'scheduled';
  if (now >= v.end) return 'ended';
  return 'active';
}

/** The amount released at `now` (an estimate: the chain uses the time of the block). */
export function releasedNow(v: VaultView, now: bigint): bigint {
  if (v.chain.state.status !== 'open') return v.claimed ?? v.total;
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
