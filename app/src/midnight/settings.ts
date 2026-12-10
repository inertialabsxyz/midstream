// The settings of the app, in localStorage. They are not secret: a contract
// address is public. Each network has its own contract address.
import type { ProvingMode } from './providers';

const key = (name: string) => `linear-pay-app:${name}`;

export const settings = {
  contractAddress: {
    get: (networkId: string): string | null =>
      localStorage.getItem(key(`${networkId}:contract`)) ?? defaultContract(networkId),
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

/** A contract address is hexadecimal (64 digits or more). The app then reads the contract to check it. */
export function normalizeContractAddress(text: string): string {
  const t = text.trim().replace(/^0x/, '').toLowerCase();
  if (!/^[0-9a-f]+$/.test(t) || t.length < 64 || t.length % 2 !== 0) {
    throw new Error('A contract address is a hexadecimal text of 64 characters or more');
  }
  return t;
}
