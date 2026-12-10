// The wallet session and a cache of the providers of each contract.
import { createContext, useContext, useMemo, type ReactNode } from 'react';
import type { AnyProviders } from './common';
import { buildProviders, type Session } from './providers';

type Ctx = { session: Session; providersFor: (zkPath: string) => Promise<AnyProviders> };
const SessionContext = createContext<Ctx | null>(null);

export function SessionProvider({ session, children }: { session: Session; children: ReactNode }) {
  const value = useMemo<Ctx>(() => {
    const cache = new Map<string, Promise<AnyProviders>>();
    return {
      session,
      providersFor: (zkPath) => {
        let p = cache.get(zkPath);
        if (!p) {
          p = buildProviders(session, zkPath);
          p.catch(() => cache.delete(zkPath));
          cache.set(zkPath, p);
        }
        return p;
      },
    };
  }, [session]);
  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSession(): Ctx {
  const c = useContext(SessionContext);
  if (!c) throw new Error('useSession is used outside SessionProvider');
  return c;
}
