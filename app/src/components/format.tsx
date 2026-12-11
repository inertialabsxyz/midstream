// Formats for amounts, tokens and times.
//
// A shielded token has no name and no decimals on chain: only a color (a
// 32-byte hash). The names come from the token list (midnight/tokens.ts). A
// token without a name shows as "Token 4f9a1c", in the smallest unit.
import { useTokens } from '../app-state';

/** A count: "12,345". Not for token amounts: use useTokens().fmt. */
export const count = (v: bigint | number): string => v.toLocaleString();

/** A small color mark that is calculated from the token color, so that the user can see which token it is. */
export const TokenDot = ({ colorHex }: { colorHex: string }) => (
  <span
    aria-hidden
    className="inline-block h-3 w-3 shrink-0 rounded-full ring-1 ring-black/10"
    style={{ background: `#${colorHex.slice(0, 6)}` }}
  />
);

/** The token: its color mark and its symbol (or "Token 4f9a1c"). */
export function Token({ colorHex, showName = false }: { colorHex: string; showName?: boolean }) {
  const { info, label } = useTokens();
  const t = info(colorHex);
  return (
    <span className="inline-flex items-center gap-1.5" title={t ? `${t.name} (${colorHex})` : colorHex}>
      <TokenDot colorHex={colorHex} />
      {label(colorHex)}
      {showName && t && <span className="text-stone-500">{t.name}</span>}
    </span>
  );
}

export const date = (s: bigint): string =>
  new Date(Number(s) * 1000).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });

export const dateTime = (s: bigint): string =>
  new Date(Number(s) * 1000).toLocaleString(undefined, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });

/** "3 days", "5 hours", "12 minutes" */
export function duration(seconds: bigint): string {
  const s = Number(seconds < 0n ? -seconds : seconds);
  const units: [number, string][] = [
    [365 * 86_400, 'year'],
    [30 * 86_400, 'month'],
    [7 * 86_400, 'week'],
    [86_400, 'day'],
    [3_600, 'hour'],
    [60, 'minute'],
  ];
  for (const [size, name] of units) {
    if (s >= size) {
      const n = Math.floor(s / size);
      return `${n} ${name}${n === 1 ? '' : 's'}`;
    }
  }
  return 'less than a minute';
}

/** "starts in 2 days", "ends in 3 weeks", "ended 1 day ago" */
export function relative(target: bigint, now: bigint, future: string, past: string): string {
  return target > now ? `${future} in ${duration(target - now)}` : `${past} ${duration(now - target)} ago`;
}

export const shortKey = (hex: string): string => (hex === 'you' ? 'you' : `${hex.slice(0, 8)}…${hex.slice(-4)}`);
