// Runs one long action (a proof takes 10 to 25 s) and shows its progress.
import { useCallback, useState } from 'react';
import { errorText } from '../midnight/wallet';
import { Notice } from './ui';

type TaskState = { busy: boolean; progress: string | null; error: string | null; done: string | null };

export function useTask() {
  const [s, set] = useState<TaskState>({ busy: false, progress: null, error: null, done: null });
  const run = useCallback(async (label: string, action: (progress: (m: string) => void) => Promise<string | void>) => {
    set({ busy: true, progress: `${label}…`, error: null, done: null });
    try {
      const done = await action((m) => set((x) => ({ ...x, progress: m })));
      set({ busy: false, progress: null, error: null, done: done || null });
    } catch (e) {
      console.error(e);
      set({ busy: false, progress: null, error: `${label} failed: ${errorText(e)}`, done: null });
    }
  }, []);
  const view = (
    <>
      {s.progress && (
        <Notice>
          <span className="mr-2 inline-block h-3 w-3 animate-spin rounded-full border-2 border-sky-700 border-t-transparent align-middle" />
          {s.progress}
        </Notice>
      )}
      {s.error && <Notice kind="error">{s.error}</Notice>}
      {s.done && <Notice kind="ok">{s.done}</Notice>}
    </>
  );
  return { busy: s.busy, run, view };
}

/** The progress text for a call: the user must approve it in the wallet, then wait for the proof. */
export const callSteps = 'Prove the call (10 to 25 s), then approve the transaction in the wallet';
