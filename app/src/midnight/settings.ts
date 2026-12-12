// The settings of the app, in localStorage. They are not secret: a contract
// address is public. Each network has its own contract address.
import type { ProvingMode } from './providers';
import { testToken } from './test-token';

const key = (name: string) => `midstream-app:${name}`;

/**
 * Only on the local devnet can the user set the vault contract (Settings). On
 * a public network, the contract comes from the build (VITE_CONTRACT_ADDRESS),
 * and an address that a user saved before is not used.
 */
export const contractEditable = (networkId: string): boolean => networkId === 'undeployed';

export const settings = {
  contractAddress: {
    get: (networkId: string): string | null =>
      contractEditable(networkId)
        ? (localStorage.getItem(key(`${networkId}:contract`)) ?? defaultContract(networkId))
        : defaultContract(networkId),
    set: (networkId: string, address: string | null) => {
      if (address) localStorage.setItem(key(`${networkId}:contract`), address);
      else localStorage.removeItem(key(`${networkId}:contract`));
    },
  },
  proving: {
    get: (): ProvingMode => (localStorage.getItem(key('proving')) === 'local' ? 'local' : 'wallet'),
    set: (mode: ProvingMode) => localStorage.setItem(key('proving'), mode),
  },
  proofServerUrl: {
    get: (fallback: string): string => localStorage.getItem(key('proofServerUrl')) ?? fallback,
    set: (url: string) => localStorage.setItem(key('proofServerUrl'), url),
  },
  /** True after the user downloaded the recovery key for this wallet account. */
  backedUp: {
    get: (account: string): boolean => localStorage.getItem(key(`backup:${account}`)) === 'yes',
    set: (account: string, done: boolean) => {
      if (done) localStorage.setItem(key(`backup:${account}`), 'yes');
      else localStorage.removeItem(key(`backup:${account}`));
    },
  },
  /**
   * The token colors (64 hex digits each) that the user accepts as a payee,
   * for each network. The vault scan ignores a payee vault of any other token
   * (docs/AUDIT.md, LP-03). Default: VITE_ACCEPTED_TOKENS.
   */
  acceptedTokens: {
    get: (networkId: string): string[] => {
      const saved = localStorage.getItem(key(`${networkId}:acceptedTokens`));
      if (saved !== null) {
        try {
          const list = JSON.parse(saved) as unknown;
          if (Array.isArray(list)) return list.filter((x): x is string => typeof x === 'string' && isTokenColor(x));
        } catch {
          // A damaged value: use the default.
        }
      }
      return defaultTokens(networkId);
    },
    set: (networkId: string, colors: string[]) => localStorage.setItem(key(`${networkId}:acceptedTokens`), JSON.stringify(colors)),
  },
  /** True after the user made a passphrase for this wallet account in this browser. */
  hasStore: {
    get: (account: string): boolean => localStorage.getItem(key(`store:${account}`)) === 'yes',
    set: (account: string) => localStorage.setItem(key(`store:${account}`), 'yes'),
  },
};

/** An operator can give the contract address at build time (VITE_CONTRACT_ADDRESS). */
function defaultContract(networkId: string): string | null {
  const fromEnv = import.meta.env.VITE_CONTRACT_ADDRESS;
  const envNetwork = import.meta.env.VITE_NETWORK_ID ?? 'undeployed';
  return fromEnv && envNetwork === networkId ? fromEnv : null;
}

/** A token color is 64 hexadecimal digits (lower case). */
const isTokenColor = (t: string) => /^[0-9a-f]{64}$/.test(t);

/**
 * An operator can give the accepted tokens at build time (VITE_ACCEPTED_TOKENS,
 * comma-separated). The test token of a test network (VITE_TEST_TOKEN_ADDRESS)
 * is also accepted by default.
 */
function defaultTokens(networkId: string): string[] {
  const fromEnv = import.meta.env.VITE_ACCEPTED_TOKENS;
  const envNetwork = import.meta.env.VITE_NETWORK_ID ?? 'undeployed';
  const list =
    fromEnv && envNetwork === networkId
      ? fromEnv.split(',').map((t) => t.trim().replace(/^0x/, '').toLowerCase()).filter(isTokenColor)
      : [];
  const test = testToken(networkId);
  return test && !list.includes(test.colorHex) ? [...list, test.colorHex] : list;
}

/**
 * Reads a list of token colors: one for each line, or separated by commas or
 * spaces. Throws for an entry that is not 64 hexadecimal digits.
 */
export function parseTokenColors(text: string): string[] {
  const list = text.split(/[\s,]+/).map((t) => t.trim().replace(/^0x/, '').toLowerCase()).filter((t) => t !== '');
  for (const t of list) if (!isTokenColor(t)) throw new Error(`"${t}" is not a token color (64 hexadecimal characters)`);
  return [...new Set(list)];
}

/** A contract address is hexadecimal (64 digits or more). The app then reads the contract to check it. */
export function normalizeContractAddress(text: string): string {
  const t = text.trim().replace(/^0x/, '').toLowerCase();
  if (!/^[0-9a-f]+$/.test(t) || t.length < 64 || t.length % 2 !== 0) {
    throw new Error('A contract address is a hexadecimal text of 64 characters or more');
  }
  return t;
}
