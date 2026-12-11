import { randomBytes } from 'node:crypto';
import { type MidnightProviders } from '@midnight-ntwrk/midnight-js-types';
import { indexerPublicDataProvider } from '@midnight-ntwrk/midnight-js-indexer-public-data-provider';
import { httpClientProofProvider } from '@midnight-ntwrk/midnight-js-http-client-proof-provider';
import { NodeZkConfigProvider } from '@midnight-ntwrk/midnight-js-node-zk-config-provider';
import { levelPrivateStateProvider } from '@midnight-ntwrk/midnight-js-level-private-state-provider';
import { validatePassword } from '@midnight-ntwrk/midnight-js-utils';
import { type MidnightWalletProvider } from './wallet.js';
import { type NetworkConfig } from './config.js';

export type VaultsCircuits = 'createVault' | 'claim' | 'cancel';

export type VaultsProviders = MidnightProviders<any>;

/**
 * The private state store: its name and its password. The store holds
 * secrets (the note opening of a private vault, the depositor key of a NIGHT
 * vault), encrypted with the password.
 *
 * For a DApp, use a FIXED name (so that the next run finds the same store) and
 * a password that the user gives. Do not put the password in the code: anyone
 * who reads the code and gets the store files can read the secrets
 * (docs/AUDIT.md, LP-06).
 */
export type PrivateStore = { name: string; password: string };

/**
 * A new store with a random password, for one test run. Nothing in it can be
 * read after the process stops. Do not use it in a DApp.
 */
export function ephemeralStore(label = 'test'): PrivateStore {
  // The store refuses a weak password (length, character classes, repeated
  // or sequential characters). A random text can fail by chance: try again.
  for (;;) {
    const password = randomBytes(24).toString('base64url') + '-Aa1';
    try {
      validatePassword(password);
      return { name: `${label}-${Date.now()}-${randomBytes(4).toString('hex')}`, password };
    } catch {
      // Try a new random password.
    }
  }
}

export function buildProviders(
    wallet: MidnightWalletProvider,
    zkConfigPath: string,
    config: NetworkConfig,
    store: PrivateStore,
): VaultsProviders {
    const zkConfigProvider = new NodeZkConfigProvider<VaultsCircuits>(zkConfigPath);

    return {
        privateStateProvider: levelPrivateStateProvider({
            privateStateStoreName: store.name,
            // The signing keys have their own level. Its default name
            // ('signing-keys') is the same for all stores of an account, and
            // the level keeps the password of the first store that used it.
            // Thus a second store with a different password fails with "The
            // password does not match this store". One level for each store.
            signingKeyStoreName: `${store.name}-signing-keys`,
            privateStoragePasswordProvider: () => store.password,
            accountId: wallet.getCoinPublicKey(),
        }),
        publicDataProvider: indexerPublicDataProvider(
            config.indexer,
            config.indexerWS,
        ),
        zkConfigProvider,
        proofProvider: httpClientProofProvider(
            config.proofServer,
            zkConfigProvider,
        ),
        walletProvider: wallet,
        config: { networkId: config.networkId, ttlSeconds: 3600 },
        midnightProvider: wallet,
    };
}
