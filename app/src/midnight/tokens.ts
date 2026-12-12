// Names for shielded tokens.
//
// A shielded token has no name, symbol or decimals on chain: only a color
// (a 32-byte hash), and the wallet API gives only the color and the balance.
// Thus the user (or the operator, with VITE_TOKEN_LIST) gives each color a
// name, a symbol and a number of decimals. The list is in localStorage, one
// for each network. The amounts on chain are always whole numbers in the
// smallest unit; the decimals change only how the app shows and reads them.

import { testToken, testTokenInfo } from './test-token';

export type TokenInfo = { colorHex: string; name: string; symbol: string; decimals: number };

const key = (networkId: string) => `midstream-app:${networkId}:tokens`;

/** The operator list: VITE_TOKEN_LIST is JSON, [{ colorHex, name, symbol, decimals }]. */
function operatorList(): TokenInfo[] {
  const raw = import.meta.env.VITE_TOKEN_LIST;
  if (!raw) return [];
  try {
    const list = JSON.parse(raw) as TokenInfo[];
    return list.filter((t) => isColor(t.colorHex)).map((t) => ({ ...t, colorHex: t.colorHex.toLowerCase() }));
  } catch {
    console.warn('VITE_TOKEN_LIST is not valid JSON');
    return [];
  }
}

export const isColor = (hex: string): boolean => /^[0-9a-f]{64}$/i.test(hex);

/** The user list over the operator list: the user can rename a token of the operator. */
export function loadTokens(networkId: string): Map<string, TokenInfo> {
  const out = new Map<string, TokenInfo>();
  // The test token has a name also when VITE_TOKEN_LIST does not give one.
  const test = testToken(networkId);
  if (test) out.set(test.colorHex, testTokenInfo(test.colorHex));
  for (const t of operatorList()) out.set(t.colorHex, t);
  try {
    const saved = JSON.parse(localStorage.getItem(key(networkId)) ?? '[]') as TokenInfo[];
    for (const t of saved) if (isColor(t.colorHex)) out.set(t.colorHex.toLowerCase(), t);
  } catch {
    // A damaged entry: keep the operator list.
  }
  return out;
}

export function saveTokens(networkId: string, tokens: Map<string, TokenInfo>): void {
  localStorage.setItem(key(networkId), JSON.stringify([...tokens.values()]));
}

/** Checks the fields of a token name. Returns a problem, or null. */
export function checkToken(t: Omit<TokenInfo, 'colorHex'>): string | null {
  if (!t.name.trim()) return 'Type a name.';
  if (t.name.trim().length > 40) return 'A name has not more than 40 characters.';
  if (!/^[A-Za-z0-9.$_-]{1,10}$/.test(t.symbol.trim())) return 'A symbol has 1 to 10 letters, digits or . $ _ -';
  if (!Number.isInteger(t.decimals) || t.decimals < 0 || t.decimals > 18) return 'Decimals is a whole number from 0 to 18.';
  return null;
}

/** "1234567" with 2 decimals → "12,345.67". Not more than `maxFraction` decimal places are shown (rounded down). */
export function formatUnits(v: bigint, decimals: number, maxFraction = decimals): string {
  const neg = v < 0n;
  const a = neg ? -v : v;
  const base = 10n ** BigInt(decimals);
  const whole = (a / base).toLocaleString();
  let frac = decimals > 0 ? (a % base).toString().padStart(decimals, '0').slice(0, maxFraction) : '';
  frac = frac.replace(/0+$/, '');
  const sep = (1.1).toLocaleString().charAt(1);
  return `${neg ? '-' : ''}${whole}${frac ? sep + frac : ''}`;
}

/** "12.5" with 2 decimals → 1250n. Accepts a dot or a comma as the decimal mark, and no group separators. */
export function parseUnits(text: string, decimals: number): bigint | null {
  const t = text.trim().replace(',', '.');
  if (!/^\d+(\.\d*)?$/.test(t)) return null;
  const [whole, frac = ''] = t.split('.');
  if (frac.length > decimals) return null;
  return BigInt(whole!) * 10n ** BigInt(decimals) + BigInt(frac.padEnd(decimals, '0') || '0');
}
