// Runs one long action (a proof takes 10 to 25 s) and shows its progress.
import { useCallback, useState } from 'react';
import { errorText } from '../midnight/wallet';
import { Notice, Spinner } from './ui';

type TaskState = { busy: boolean; progress: string | null; error: string | null; done: string | null };

export function useTask() {
  const [s, set] = useState<TaskState>({ busy: false, progress: null, error: null, done: null });
  const run = useCallback(
    async (label: string, action: (progress: (m: string) => void) => Promise<string | void>): Promise<boolean> => {
      set({ busy: true, progress: label, error: null, done: null });
      try {
        const done = await action((m) => set((x) => ({ ...x, progress: m })));
        set({ busy: false, progress: null, error: null, done: done || null });
        return true;
      } catch (e) {
        console.error(e);
        set({ busy: false, progress: null, error: errorText(e), done: null });
        return false;
      }
    },
    [],
  );
  const clear = useCallback(() => set({ busy: false, progress: null, error: null, done: null }), []);
  const view = (
    <>
      {s.progress && (
        <Notice>
          <span className="flex items-center gap-2">
            <Spinner className="text-sky-700" />
            {s.progress}
          </span>
        </Notice>
      )}
      {s.error && (
        <Notice kind="error" title="That did not work">
          {s.error}
        </Notice>
      )}
      {s.done && <Notice kind="ok">{s.done}</Notice>}
    </>
  );
  return { busy: s.busy, run, clear, view };
}

/** The progress text for a transaction. */
export const txSteps = 'Preparing a private proof (10 to 30 seconds). Then approve the transaction in your wallet.';
