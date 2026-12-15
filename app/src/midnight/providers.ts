// The midnight-js providers for the browser. Each Node provider of
// src/providers.ts has a browser replacement:
//
//   provider              Node (src/providers.ts)     Browser (here)
//   --------------------  --------------------------  ---------------------------------------
//   publicDataProvider    indexer from src/config.ts  indexer of the wallet (or VITE_INDEXER_*)
//   zkConfigProvider      NodeZkConfigProvider        FetchZkConfigProvider (the page origin)
//   proofProvider         local proof server          the wallet, or a local proof server
//   privateStateProvider  LevelDB on disk             LevelDB on IndexedDB (private-state.ts)
//   walletProvider        wallet SDK                  the wallet: balanceUnsealedTransaction
//   midnightProvider      wallet SDK                  the wallet: submitTransaction
import type { ConnectedAPI } from '@midnightntwrk/dapp-connector-api';
import { dappConnectorProofProvider } from '@midnight-ntwrk/midnight-js-dapp-connector-proof-provider';
import { FetchZkConfigProvider } from '@midnight-ntwrk/midnight-js-fetch-zk-config-provider';
import { httpClientProofProvider } from '@midnight-ntwrk/midnight-js-http-client-proof-provider';
import { connectAllowed } from './csp';
import { indexerPublicDataProvider } from '@midnight-ntwrk/midnight-js-indexer-public-data-provider';
import { CostModel, Transaction } from '@midnight-ntwrk/midnight-js-protocol/v9';
import {
  createLedger9MidnightProvider,
  createLedger9WalletProvider,
  type MidnightProviders,
  type ProofProvider,
  type ZKConfigProvider,
} from '@midnight-ntwrk/midnight-js-types';
import { fromHex, parseCoinPublicKeyToHex, parseEncPublicKeyToHex, toHex } from '@midnight-ntwrk/midnight-js-utils';
import { openPrivateState } from './private-state';

/**
 * Where the ZK proofs are made.
 *  - wallet: the wallet proves (ConnectedAPI.getProvingProvider). Lace sends
 *    the request to the proof server in its settings.
 *  - local: a proof server that you run (`make proof-up`, port 6300).
 * Do not use a public proof server: it sees the private inputs of the proof
 * (the note, the secret key). The note is enough to see a vault and to stop
 * it (private-vaults.compact: the opening is the authorization).
 */
export type ProvingMode = 'wallet' | 'local';
export type Proving = { mode: ProvingMode; proofServerUrl: string };
export const DEFAULT_PROOF_SERVER_URL = 'http://127.0.0.1:6300';

/**
 * Where the proof inputs go.
 *  - local: a proof server on this computer.
 *  - remote: a proof server on another computer. It sees the notes.
 *  - unknown: the wallet proves, and it does not tell where.
 * `url`: the address of the proof server, if known.
 */
export type ProofDestination = { kind: 'local' | 'remote' | 'unknown'; url?: string };

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

/** True if the URL is a server on this computer. False for a URL that does not parse. */
export function isLocalUrl(url: string): boolean {
  try {
    const host = new URL(url).hostname.toLowerCase();
    return LOCAL_HOSTS.has(host) || host.endsWith('.localhost');
  } catch {
    return false;
  }
}

export function proofDestination(proving: Proving, walletProverUri: string | undefined): ProofDestination {
  const url = proving.mode === 'local' ? proving.proofServerUrl : walletProverUri;
  if (!url) return { kind: 'unknown' };
  return { kind: isLocalUrl(url) ? 'local' : 'remote', url };
}

/** What all providers of one wallet session share. */
export type Session = {
  api: ConnectedAPI;
  networkId: string;
  /** Hex. */
  coinPublicKey: string;
  /** Hex. The Zswap encryption public key of the wallet. */
  encryptionPublicKey: string;
  /** Bech32m. */
  unshieldedAddress: string;
  indexerUri: string;
  indexerWsUri: string;
  /**
   * The password of the private state store (private-state.ts). Not the
   * passphrase: the app forgets the passphrase after the unlock.
   */
  storePassword: string;
  proving: Proving;
  /**
   * The proof server in the wallet settings, if the wallet tells it
   * (Configuration.proverServerUri, deprecated: many wallets do not give it).
   */
  walletProverUri?: string;
};

/** Reads the keys and the indexer of the connected wallet. */
export async function readSession(api: ConnectedAPI, proving: Proving): Promise<Session> {
  const config = await api.getConfiguration();
  const { shieldedCoinPublicKey, shieldedEncryptionPublicKey } = await api.getShieldedAddresses();
  const { unshieldedAddress } = await api.getUnshieldedAddress();
  const indexerUri = import.meta.env.VITE_INDEXER_URI ?? config.indexerUri;
  const indexerWsUri = import.meta.env.VITE_INDEXER_WS_URI ?? config.indexerWsUri;
  for (const url of [indexerUri, indexerWsUri]) {
    if (!connectAllowed(url)) {
      throw new Error(
        `Your wallet uses the indexer ${url}. This site can connect only to an indexer of Midnight or Blockfrost, or to an indexer on your computer.`,
      );
    }
  }
  return {
    api,
    networkId: config.networkId,
    // The wallet can give Bech32m. The ledger uses hex. parse*ToHex keeps hex as it is.
    coinPublicKey: parseCoinPublicKeyToHex(shieldedCoinPublicKey, config.networkId),
    encryptionPublicKey: parseEncPublicKeyToHex(shieldedEncryptionPublicKey, config.networkId),
    unshieldedAddress,
    indexerUri,
    indexerWsUri,
    storePassword: '',
    proving,
    walletProverUri: config.proverServerUri || undefined,
  };
}

/**
 * Runs a wallet call. A wallet rejects with a plain object { type, code,
 * reason }, not an Error. midnight-js keeps only the message of an Error in
 * its `cause` chain, so it would show this object as "[object Object]". Thus
 * change it to an Error that holds the reason.
 */
async function walletCall<T>(what: string, call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (e) {
    if (e instanceof Error) throw e;
    const x = (e ?? {}) as { code?: string; reason?: string; message?: string };
    let detail = x.reason ?? x.message;
    if (detail === undefined) {
      try {
        detail = JSON.stringify(e);
      } catch {
        detail = String(e);
      }
    }
    throw new Error(`The wallet refused ${what}${x.code ? ` (${x.code})` : ''}: ${detail}`);
  }
}

async function proofProviderFor<C extends string>(s: Session, zk: ZKConfigProvider<C>): Promise<ProofProvider> {
  if (s.proving.mode === 'local') {
    if (!connectAllowed(s.proving.proofServerUrl)) {
      throw new Error(`This site can send proofs only to a proof server on your computer (localhost or 127.0.0.1), not to ${s.proving.proofServerUrl}.`);
    }
    return httpClientProofProvider(s.proving.proofServerUrl, zk);
  }
  // Not all wallets can make proofs (for example, Lace before 2.1.0).
  if (typeof s.api.getProvingProvider !== 'function') {
    throw new Error('Your wallet cannot make proofs. In Settings, under "Private proofs", choose a proof server on your computer.');
  }
  return dappConnectorProofProvider(s.api, zk, CostModel.initialCostModel());
}

/**
 * The providers for one contract. `zkPath`: the served path of its ZK files
 * (contracts.ts ZK_PATH). Each call makes a new private state provider.
 */
export async function buildProviders<C extends string = string>(s: Session, zkPath: string): Promise<MidnightProviders<C>> {
  const zkConfigProvider = new FetchZkConfigProvider<C>(new URL(zkPath, window.location.origin).toString(), {
    fetchFunc: fetch.bind(window),
  });
  const publicDataProvider = indexerPublicDataProvider({
    queryURL: s.indexerUri,
    subscriptionURL: s.indexerWsUri,
    // The default comes from isomorphic-ws, which has no named export in the
    // browser build. Give the browser WebSocket.
    webSocket: window.WebSocket as never,
  });
  const walletProvider = createLedger9WalletProvider({
    getCoinPublicKey: () => s.coinPublicKey,
    getEncryptionPublicKey: () => s.encryptionPublicKey,
    // The wallet adds the fee inputs, signs and binds. The connector uses hex
    // and has no TTL: the wallet sets the expiry.
    balanceTx: async (tx) => {
      const { tx: balanced } = await walletCall('to balance the transaction', () =>
        s.api.balanceUnsealedTransaction(toHex(tx.serialize())),
      );
      return Transaction.deserialize('signature', 'proof', 'binding', fromHex(balanced));
    },
  });
  const midnightProvider = createLedger9MidnightProvider(async (tx) => {
    const id = tx.deserialize({ v9: Transaction }).identifiers()[0];
    if (id === undefined) throw new Error('The transaction has no identifier');
    await walletCall('to submit the transaction', () => s.api.submitTransaction(toHex(tx.serialize())));
    return id;
  });
  return {
    privateStateProvider: openPrivateState(s.coinPublicKey, s.storePassword),
    publicDataProvider,
    zkConfigProvider,
    proofProvider: await proofProviderFor(s, zkConfigProvider),
    walletProvider,
    midnightProvider,
    config: { networkId: s.networkId, ttlSeconds: 3600 },
  } as MidnightProviders<C>;
}
