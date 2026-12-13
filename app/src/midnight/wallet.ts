// Find and connect a Midnight wallet (DApp Connector API 4.x).
//
// A wallet adds its InitialAPI to window.midnight under a new UUID key on
// each page load (Lace does this). Thus we read all entries and identify a
// wallet by its rdns and apiVersion. We never use a fixed key.
import type { ConnectedAPI, InitialAPI } from '@midnightntwrk/dapp-connector-api';

/** The networks that the user can choose. The id must agree with the network that is set in the wallet. */
export const NETWORKS = [
  { id: 'undeployed', label: 'Local devnet (undeployed)' },
  { id: 'preview', label: 'Preview' },
  { id: 'preprod', label: 'Preprod' },
] as const;

export const networkLabel = (id: string): string =>
  id === 'mainnet' ? 'Mainnet' : (NETWORKS.find((n) => n.id === id)?.label ?? id);

/**
 * The network of a site for a public network (VITE_NETWORK_ID is preview,
 * preprod or mainnet): the user cannot choose a different one, because the
 * site has contracts only there. Null on a devnet build: the user chooses.
 */
export const fixedNetworkId = (): string | null => {
  const id = import.meta.env.VITE_NETWORK_ID;
  return id && id !== 'undeployed' ? id : null;
};

/** The network that the Connect card uses: the fixed network, else the last choice, else the local devnet. */
export const defaultNetworkId = (): string =>
  fixedNetworkId() ?? localStorage.getItem('midstream-app:network') ?? import.meta.env.VITE_NETWORK_ID ?? 'undeployed';

export const findWallets = (): InitialAPI[] =>
  Object.values(window.midnight ?? {}).filter(
    (w): w is InitialAPI =>
      !!w && typeof w === 'object' && typeof w.connect === 'function' && typeof w.apiVersion === 'string' && w.apiVersion.startsWith('4.'),
  );

/**
 * Connects to `wallet` on `networkId`. Call it from a click handler: the
 * wallet opens a window to ask the user. The wallet refuses the connection
 * ("Network ID mismatch") if it is set to a different network.
 */
export async function connectWallet(wallet: InitialAPI, networkId: string): Promise<ConnectedAPI> {
  let api: ConnectedAPI;
  try {
    api = await wallet.connect(networkId);
  } catch (e) {
    if (/network id mismatch/i.test(errorText(e))) {
      throw new Error(
        fixedNetworkId()
          ? `${wallet.name} is set to a different network. This app runs on ${networkLabel(networkId)}: ` +
              `in ${wallet.name}, change the network to ${networkLabel(networkId)}, then connect again.`
          : `${wallet.name} is set to a different network than "${networkId}". ` +
              `Choose the network of the wallet here, or change the network in the wallet settings, then connect again.`,
      );
    }
    throw e;
  }
  const status = await api.getConnectionStatus();
  if (status.status !== 'connected') throw new Error('The wallet did not connect');
  if (status.networkId !== networkId) {
    throw new Error(`The wallet is on ${networkLabel(status.networkId)}, not on ${networkLabel(networkId)}. Change the network in the wallet.`);
  }
  localStorage.setItem('midstream-app:network', networkId);
  return api;
}

/**
 * The text of an error for the user. A wallet error has type
 * DAppConnectorAPIError and a reason. Other errors have a message, and
 * possibly a `cause` chain: midnight-js puts the reason of a failed provider
 * call there, some levels down. Show each new message of the chain.
 */
export const errorText = (e: unknown): string => {
  const parts: string[] = [];
  for (let x = e as Record<string, unknown> | undefined, depth = 0; x != null && depth < 8; depth++) {
    let text: string;
    if (x.type === 'DAppConnectorAPIError') text = String(x.reason ?? 'The wallet refused the request');
    else if (typeof x.message === 'string' && x.message) text = x.message;
    else if (typeof x.name === 'string' && x.name) text = x.name;
    else text = String(x);
    text = text.replace(/^(Error: )+/, '').trim();
    if (text && !parts.some((p) => p.includes(text))) parts.push(text);
    x = x.cause as Record<string, unknown> | undefined;
  }
  return parts.join(' ← ') || String(e);
};
