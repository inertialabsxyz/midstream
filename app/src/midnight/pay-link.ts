// The share link of a payment address: <app URL>#pay/<address>.
//
// The address is in the fragment (after #). A browser does not send the
// fragment to the server, so the server of the app does not see it.
import { decodePaymentAddress } from '../../../contracts/private-vaults-delivery.js';

const PREFIX = 'pay/';

/** The link that opens New vault with this payee. */
export function payLink(address: string): string {
  const { origin, pathname } = window.location;
  return `${origin}${pathname}#${PREFIX}${address}`;
}

const PENDING = 'midstream-app:pending-pay';

const valid = (address: string): boolean => {
  try {
    return decodePaymentAddress(address).zswapEncKey !== undefined;
  } catch {
    return false;
  }
};

/**
 * The payment address of the link that the user opened, or null. Only a valid
 * long address. The address is kept for this browser tab (sessionStorage), so
 * that it stays after the user goes to another page first (for example to
 * set the contract), until forgetPayLink.
 */
export function readPayLink(hash: string = window.location.hash): string | null {
  const h = hash.startsWith('#') ? hash.slice(1) : hash;
  if (h.startsWith(PREFIX)) {
    const address = decodeURIComponent(h.slice(PREFIX.length)).trim();
    if (!valid(address)) return null;
    sessionStorage.setItem(PENDING, address);
    return address;
  }
  const kept = sessionStorage.getItem(PENDING);
  return kept && valid(kept) ? kept : null;
}

/** After the vault is made, or when the user clears the payee. */
export const forgetPayLink = (): void => sessionStorage.removeItem(PENDING);

/** "pvault1abab…f3a9" */
export const shortAddress = (a: string): string => (a.length > 26 ? `${a.slice(0, 13)}…${a.slice(-6)}` : a);
