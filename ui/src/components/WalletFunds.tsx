// NIGHT and DUST of the connected wallet. NIGHT does not pay fees: it makes
// DUST after you register it for DUST generation in the wallet. Every
// transaction pays its fee in DUST.
import { useEffect, useState } from 'react';
import type { ConnectedAPI } from '@midnightntwrk/dapp-connector-api';
import { formatAmount } from '../midnight/common';
import { errorText } from '../midnight/wallet';

const NIGHT_DECIMALS = 6; // 1 NIGHT = 10^6 STAR
const DUST_DECIMALS = 15; // 1 DUST = 10^15 SPECK
const NIGHT = '0'.repeat(64);
/** A contract deploy costs about 1 DUST. Below this, show a warning. */
const LOW_DUST = 2n * 10n ** 15n;
const POLL_MS = 10_000;

type Funds = { night: bigint; dust: bigint; cap: bigint };

const short = (v: bigint, d: number) => {
  const s = formatAmount(v, d);
  const [i, f = ''] = s.split('.');
  return f ? `${i}.${f.slice(0, 3)}` : i!;
};

export function WalletFunds({ api }: { api: ConnectedAPI }) {
  const [funds, setFunds] = useState<Funds | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let stop = false;
    const read = async () => {
      try {
        const [unshielded, dust] = await Promise.all([api.getUnshieldedBalances(), api.getDustBalance()]);
        if (!stop) {
          setFunds({ night: unshielded[NIGHT] ?? 0n, dust: dust.balance, cap: dust.cap });
          setError(null);
        }
      } catch (e) {
        if (!stop) setError(errorText(e));
      }
    };
    void read();
    const id = setInterval(read, POLL_MS);
    return () => {
      stop = true;
      clearInterval(id);
    };
  }, [api]);

  if (error) return <span className="text-xs text-red-700">Balances: {error}</span>;
  if (!funds) return <span className="text-xs text-slate-500">Read the balances…</span>;
  const hint =
    funds.night === 0n
      ? 'The wallet has no NIGHT.'
      : funds.cap === 0n
        ? 'The NIGHT makes no DUST: register it for DUST generation in the wallet ("Generate tDUST").'
        : funds.dust < LOW_DUST
          ? 'DUST increases with time. Wait for 2 DUST or more before a deploy.'
          : null;
  return (
    <div className="text-xs">
      <span className="font-medium">{short(funds.night, NIGHT_DECIMALS)} NIGHT</span>
      {' · '}
      <span className="font-medium" title="Every transaction pays its fee in DUST">
        {short(funds.dust, DUST_DECIMALS)} DUST
      </span>
      <span className="text-slate-500"> (max {short(funds.cap, DUST_DECIMALS)})</span>
      {hint && <div className="text-amber-700">{hint}</div>}
    </div>
  );
}
