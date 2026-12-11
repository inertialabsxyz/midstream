// The activity of the vaults: created, claims and stops, from the chain scan.
//
// The wallet API cannot give this: its getTxHistory gives only a hash and a
// status, and Lace does not implement it. The app reads the vault calls
// from the indexer, and knows the amounts from the notes.
import { useApp, useTokens } from '../app-state';
import { type VaultEvent, type VaultView, vaultTitle } from '../midnight/vault-view';
import { shortKey, Token } from './format';
import { Mono } from './ui';

type Item = { v: VaultView; e: VaultEvent };

const when = (ms: number | undefined) =>
  ms === undefined
    ? '—'
    : new Date(ms).toLocaleString(undefined, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });

function useEventText() {
  const { fmtWithSymbol } = useTokens();
  return ({ v, e }: Item): string => {
    const m = (x: bigint) => fmtWithSymbol(v.colorHex, x);
    const payee = v.role === 'depositor' ? 'The payee' : 'You';
    switch (e.kind) {
      case 'create':
        return v.role === 'payee' ? `${shortKey(v.counterparty)} locked ${m(v.total)} for you` : `You locked ${m(v.total)}`;
      case 'claim':
        return `${payee} took ${m(e.toPayee)}`;
      case 'cancel': {
        const parts = [];
        if (e.toPayee > 0n) parts.push(`${m(e.toPayee)} to ${v.role === 'depositor' ? 'the payee' : 'you'}`);
        if (e.toDepositor > 0n) parts.push(`${m(e.toDepositor)} back to ${v.role === 'payee' ? 'the payer' : 'you'}`);
        return `Stopped${parts.length ? `: ${parts.join(', ')}` : ''}`;
      }
    }
  };
}

const DOT: Record<VaultEvent['kind'], string> = { create: 'bg-sky-500', claim: 'bg-teal-600', cancel: 'bg-stone-400' };

/** The activity of one vault (on its card). */
export function VaultActivity({ v }: { v: VaultView }) {
  const text = useEventText();
  return (
    <ol className="mt-3 space-y-2 border-l border-stone-200 pl-4">
      {v.history.map((e) => (
        <li key={`${e.kind}-${e.txId}`} className="relative text-sm">
          <span className={`absolute -left-[1.3rem] top-1.5 h-2 w-2 rounded-full ${DOT[e.kind]}`} />
          <p>{text({ v, e })}</p>
          <p className="text-xs text-stone-500">
            {when(e.timeMs)} · block {e.height} · <Mono className="text-xs">{e.txId.slice(0, 10)}…</Mono>
          </p>
        </li>
      ))}
    </ol>
  );
}

/** The activity of all vaults, newest first (wallet panel). */
export function AllActivity({ vaults, limit = 20 }: { vaults: VaultView[]; limit?: number }) {
  const text = useEventText();
  const { labels } = useApp();
  const items: Item[] = vaults
    .flatMap((v) => v.history.map((e) => ({ v, e })))
    .sort((a, b) => b.e.height - a.e.height || (b.e.timeMs ?? 0) - (a.e.timeMs ?? 0))
    .slice(0, limit);
  if (items.length === 0) return <p className="text-sm text-stone-500">No vault activity yet.</p>;
  return (
    <ul className="divide-y divide-stone-100">
      {items.map((it) => (
        <li key={`${it.e.kind}-${it.e.txId}-${it.v.id}`} className="flex items-start justify-between gap-3 py-2.5">
          <div className="flex items-start gap-2.5">
            <span className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${DOT[it.e.kind]}`} />
            <div>
              <p className="text-sm">{text(it)}</p>
              <p className="text-xs text-stone-500">
                {vaultTitle(it.v, labels) ? `${vaultTitle(it.v, labels)} · ` : ''}
                {when(it.e.timeMs)}
              </p>
            </div>
          </div>
          <span className="shrink-0 text-xs">
            <Token colorHex={it.v.colorHex} />
          </span>
        </li>
      ))}
    </ul>
  );
}
