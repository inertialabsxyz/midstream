// The balances of the connected wallet, for the wallet panel and the New
// vault page. The wallet API gives shielded balances by token color.
import { useCallback, useEffect, useState } from 'react';
import { useApp } from '../app-state';
import { errorText } from '../midnight/wallet';
import { usePoll } from './poll';

/** The shielded balances are read again at this interval, while the tab is visible. */
const POLL_MS = 15_000;

export type ShieldedBalance = { colorHex: string; balance: bigint };

/**
 * The shielded tokens in the wallet (balance more than 0), largest first.
 * Read when `active` becomes true, then every 15 s. A read by the timer does
 * not show the loading state.
 */
export function useShieldedBalances(active = true) {
  const { session } = useApp();
  const [tokens, setTokens] = useState<ShieldedBalance[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const load = useCallback(async (quiet = false) => {
    if (!quiet) {
      setLoading(true);
      setError(null);
    }
    try {
      const b = await session.api.getShieldedBalances();
      setTokens(
        Object.entries(b)
          .filter(([, v]) => v > 0n)
          .map(([colorHex, balance]) => ({ colorHex: colorHex.toLowerCase(), balance }))
          .sort((a, b) => (b.balance > a.balance ? 1 : b.balance < a.balance ? -1 : 0)),
      );
      setError(null);
    } catch (e) {
      setError(errorText(e));
    } finally {
      if (!quiet) setLoading(false);
    }
  }, [session]);
  useEffect(() => {
    if (active) void load();
  }, [load, active]);
  usePoll(() => load(true), POLL_MS, active);
  return { tokens, error, loading, reload: () => load() };
}
