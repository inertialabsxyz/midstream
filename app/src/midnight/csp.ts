// The hosts that the page can connect to. The Content-Security-Policy in
// vercel.json (connect-src) allows the same hosts, and the browser blocks all
// other hosts. Thus a script that gets into the page cannot send a secret
// (the store password, a note key) to a host of the attacker.
//
// The app checks a URL here first, so that the user sees a clear error and
// not a blocked request. src/test/csp.sim.test.ts makes sure that this list
// and vercel.json agree. Change both together.

/** connect-src sources, in the order of vercel.json, without 'self'. */
export const CONNECT_SOURCES = [
  'http://localhost:*',
  'http://127.0.0.1:*',
  'https://localhost:*',
  'https://127.0.0.1:*',
  'ws://localhost:*',
  'ws://127.0.0.1:*',
  'https://*.midnight.network',
  'wss://*.midnight.network',
  'https://*.blockfrost.io',
  'wss://*.blockfrost.io',
] as const;

/** True if the Content-Security-Policy lets the page connect to this URL. */
export function connectAllowed(url: string): boolean {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  // 'self'. No window in Node (the tests).
  if (u.origin === (globalThis as { location?: { origin: string } }).location?.origin) return true;
  return CONNECT_SOURCES.some((src) => {
    const [scheme, rest] = src.split('://') as [string, string];
    if (u.protocol !== `${scheme}:`) return false;
    const host = rest.replace(/:\*$/, '');
    if (host.startsWith('*.')) return u.hostname.endsWith(host.slice(1));
    // 'localhost:*' allows any port. A source without a port allows only the default port.
    return u.hostname === host && (rest.endsWith(':*') || u.port === '');
  });
}
