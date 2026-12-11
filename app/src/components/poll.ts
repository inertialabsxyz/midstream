// Reads data again at an interval, while the tab is visible.
//
// A hidden tab does not poll: it saves requests to the wallet and the
// indexer. When the tab becomes visible again, the hook reads at once.
// A read does not start while the last read of this hook is still running.
import { useEffect, useRef } from 'react';

export function usePoll(read: () => Promise<unknown>, ms: number, enabled = true): void {
  const readRef = useRef(read);
  readRef.current = read;
  useEffect(() => {
    if (!enabled) return;
    let running = false;
    const tick = async () => {
      if (running || document.visibilityState !== 'visible') return;
      running = true;
      try {
        await readRef.current();
      } catch {
        // The read shows its own error.
      } finally {
        running = false;
      }
    };
    const id = setInterval(() => void tick(), ms);
    const onVisible = () => {
      if (document.visibilityState === 'visible') void tick();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearInterval(id);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [ms, enabled]);
}
