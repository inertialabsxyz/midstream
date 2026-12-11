// NIGHT and DUST of the connected wallet. NIGHT does not pay fees: it makes
// DUST after you register it for DUST generation in the wallet. Every
// transaction pays its fee in DUST.
import { useEffect, useState } from 'react';
import type { ConnectedAPI } from '@midnightntwrk/dapp-connector-api';
import { formatUnits } from '../midnight/tokens';
import { errorText } from '../midnight/wallet';

export const NIGHT_DECIMALS = 6; // 1 NIGHT = 10^6 STAR
export const DUST_DECIMALS = 15; // 1 DUST = 10^15 SPECK
const NIGHT = '0'.repeat(64);
/** A transaction costs less than 1 DUST. Below this, show a warning. */
const LOW_DUST = 2n * 10n ** 15n;
const POLL_MS = 10_000;

export type Funds = { night: bigint; dust: bigint; cap: bigint };

/** NIGHT and DUST, read again every 10 s. */
export function useFunds(api: ConnectedAPI) {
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
  return { funds, error };
}

export const night = (v: bigint) => formatUnits(v, NIGHT_DECIMALS, 2);
export const dust = (v: bigint) => formatUnits(v, DUST_DECIMALS, 3);

/** A warning about the fees, or null if the wallet can pay fees. */
export function feeHint(f: Funds): string | null {
  if (f.night === 0n && f.dust === 0n) return 'Your wallet has no NIGHT. You need NIGHT to make DUST, which pays the fees.';
  if (f.cap === 0n) return 'Your NIGHT makes no DUST. In your wallet, register the NIGHT for DUST generation.';
  if (f.dust < LOW_DUST) return 'Your DUST is low. It increases with time. Wait a little before the next transaction.';
  return null;
}
