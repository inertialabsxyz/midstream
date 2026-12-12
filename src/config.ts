export type NetworkConfig = {
  networkId: string;
  indexer: string;
  indexerWS: string;
  node: string;
  nodeWS: string;
  proofServer: string;
  // Human-facing faucet page for topping up test wallets. Not a programmatic
  // drip endpoint — the tests assume seeds in .env.<network> are pre-funded.
  faucet: string;
};

export const LOCAL_CONFIG: NetworkConfig = {
  networkId: 'undeployed',
  indexer: 'http://127.0.0.1:8088/api/v4/graphql',
  indexerWS: 'ws://127.0.0.1:8088/api/v4/graphql/ws',
  node: 'http://127.0.0.1:9944',
  nodeWS: 'ws://127.0.0.1:9944',
  proofServer: 'http://127.0.0.1:6300',
  faucet: '',
};

export const PREVIEW_CONFIG: NetworkConfig = {
  networkId: 'preview',
  indexer: 'https://indexer.preview.midnight.network/api/v4/graphql',
  indexerWS: 'wss://indexer.preview.midnight.network/api/v4/graphql/ws',
  node: 'https://rpc.preview.midnight.network',
  nodeWS: 'wss://rpc.preview.midnight.network',
  proofServer: process.env['MIDNIGHT_PROOF_SERVER'] ?? 'http://127.0.0.1:6300',
  faucet: 'https://midnight-tmnight-preview.nethermind.dev/',
};

// Preprod and Mainnet go through Blockfrost. Midnight retired its Preprod and
// Mainnet endpoints on 9 October 2026 (the indexer now answers HTTP 410). Blockfrost
// refuses a request without a project token for that network. The SDK clients
// take only URLs, so the token goes in the `project_id` query parameter. Put
// BLOCKFROST_PROJECT_ID in the gitignored .env.<network>. Never write it in a
// source file, and never put it in the browser app (VITE_*): the bundle is
// public.
export function withBlockfrostKey(url: string, projectId: string): string {
  const sep = url.includes('?') ? '&' : '?';
  return `${url}${sep}project_id=${encodeURIComponent(projectId)}`;
}

/** Removes the Blockfrost token from a URL, so that it can go to a log. */
export function redactUrl(url: string): string {
  return url.replace(/([?&]project_id=)[^&]*/g, '$1<redacted>');
}

/**
 * Preprod or Mainnet through Blockfrost. Made at call time, so that it sees
 * the env loaded from .env.<network>. A Blockfrost token works on one network
 * only: a Preprod token does not work on Mainnet.
 */
function blockfrostConfig(network: 'preprod' | 'mainnet', faucet: string): NetworkConfig {
  const projectId = process.env['BLOCKFROST_PROJECT_ID']?.trim();
  if (!projectId) {
    throw new Error(
      `BLOCKFROST_PROJECT_ID is not set. Add your Midnight ${network} project token ` +
        `to .env.${network} (gitignored), or export it in your shell.`,
    );
  }
  return {
    networkId: network,
    indexer: withBlockfrostKey(`https://midnight-${network}.blockfrost.io/api/v0`, projectId),
    indexerWS: withBlockfrostKey(`wss://midnight-${network}.blockfrost.io/api/v0/ws`, projectId),
    node: withBlockfrostKey(`https://rpc.midnight-${network}.blockfrost.io`, projectId),
    nodeWS: withBlockfrostKey(`wss://rpc.midnight-${network}.blockfrost.io`, projectId),
    proofServer: process.env['MIDNIGHT_PROOF_SERVER'] ?? 'http://127.0.0.1:6300',
    faucet,
  };
}

export const preprodConfig = (): NetworkConfig =>
  blockfrostConfig('preprod', 'https://midnight-tmnight-preprod.nethermind.dev/');

/** Mainnet has no faucet: the wallet needs real NIGHT. */
export const mainnetConfig = (): NetworkConfig => blockfrostConfig('mainnet', '');

export function getConfig(): NetworkConfig {
  const network = process.env['MIDNIGHT_NETWORK'] ?? 'local';
  if (network === 'local') return LOCAL_CONFIG;
  if (network === 'preview') return PREVIEW_CONFIG;
  if (network === 'preprod') return preprodConfig();
  if (network === 'mainnet') return mainnetConfig();
  throw new Error(
    `Unknown network: ${network}. Supported: 'local', 'preview', 'preprod', 'mainnet'.`,
  );
}
