// The balances of the connected wallet, for the wallet panel and the New
// vault page. The wallet API gives shielded balances by token color.
import { useCallback, useEffect, useState } from 'react';
import { useApp } from '../app-state';
import { errorText } from '../midnight/wallet';

export type ShieldedBalance = { colorHex: string; balance: bigint };

/** The shielded tokens in the wallet (balance more than 0), largest first. */
export function useShieldedBalances(active = true) {
  const { session } = useApp();
  const [tokens, setTokens] = useState<ShieldedBalance[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const b = await session.api.getShieldedBalances();
      setTokens(
        Object.entries(b)
          .filter(([, v]) => v > 0n)
          .map(([colorHex, balance]) => ({ colorHex: colorHex.toLowerCase(), balance }))
          .sort((a, b) => (b.balance > a.balance ? 1 : b.balance < a.balance ? -1 : 0)),
      );
    } catch (e) {
      setError(errorText(e));
    } finally {
      setLoading(false);
    }
  }, [session]);
  useEffect(() => {
    if (active) void load();
  }, [load, active]);
  return { tokens, error, loading, reload: load };
}
