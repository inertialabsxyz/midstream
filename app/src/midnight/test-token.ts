// The test token: the demo shielded token (contracts/demo-token.compact) on a
// test network. Any wallet can mint it, so the app works as a faucet: the
// "Get test tokens" button mints coins to the wallet of the user.
//
// The operator deploys it with make deploy-token-<network> and sets
// VITE_TEST_TOKEN_ADDRESS. The app shows the button only when the wallet is on
// VITE_NETWORK_ID, and never on Mainnet. The color comes from the address:
// tokenType(pad(32, "midstream:demo-token:"), address).
//
// Privacy: the mint amount is public (it is in the mint effect). The
// recipient is not: the coin key and the nonce go only into the coin commitment.
import { submitCallTx } from '@midnight-ntwrk/midnight-js-contracts';
import { CompiledContract } from '@midnight-ntwrk/midnight-js-protocol/v9/compact-js';
import { rawTokenType } from '@midnight-ntwrk/midnight-js-protocol/v9';
import { Contract as DemoTokenContract } from '../../../contracts/managed/demo-token/contract/index.js';
import { random32 } from '../../../contracts/private-vaults-witnesses.js';
import { type AnyProviders, type CallOptions, type Progress, callWithRetry, hexToBytes } from './common';
import type { Session } from './providers';
import type { TokenInfo } from './tokens';

/** The served path of the ZK files of the demo token (app/public/demo-token). */
export const TEST_TOKEN_ZK_PATH = 'demo-token';

const CompiledDemoToken = CompiledContract.make('DemoTokenContract', DemoTokenContract).pipe(
  CompiledContract.withVacantWitnesses,
  CompiledContract.withCompiledFileAssets(TEST_TOKEN_ZK_PATH),
);

/** The domain separator of demo-token.compact (contracts/index.ts DEMO_TOKEN_DOMAIN). */
const DOMAIN = 'midstream:demo-token:';

export const TEST_TOKEN_DECIMALS = 6;
/** One click mints this amount: 1,000 tokens. */
export const TEST_MINT_AMOUNT = 1_000n * 10n ** BigInt(TEST_TOKEN_DECIMALS);

export type TestToken = { address: string; colorHex: string };

function pad32(s: string): Uint8Array {
  const out = new Uint8Array(32);
  out.set(new TextEncoder().encode(s));
  return out;
}

/** The test token of this network, or null if the operator did not set one. */
export function testToken(networkId: string): TestToken | null {
  const address = import.meta.env.VITE_TEST_TOKEN_ADDRESS?.trim().replace(/^0x/, '').toLowerCase();
  const envNetwork = import.meta.env.VITE_NETWORK_ID ?? 'undeployed';
  if (!address || envNetwork !== networkId || networkId === 'mainnet') return null;
  if (!/^[0-9a-f]+$/.test(address) || address.length < 64) {
    console.warn('VITE_TEST_TOKEN_ADDRESS is not a contract address');
    return null;
  }
  return { address, colorHex: rawTokenType(pad32(DOMAIN), address).toLowerCase() };
}

/** The name of the test token, if the operator list (VITE_TOKEN_LIST) does not name it. */
export const testTokenInfo = (colorHex: string): TokenInfo => ({
  colorHex,
  name: 'Test token',
  symbol: 'tTEST',
  decimals: TEST_TOKEN_DECIMALS,
});

/** Mints `amount` of the test token to the shielded wallet of the user. */
export async function mintTestTokens(
  s: Session,
  providers: AnyProviders,
  token: TestToken,
  amount: bigint,
  progress: Progress,
): Promise<{ txId: string }> {
  const res = await callWithRetry(
    () =>
      submitCallTx(providers, {
        compiledContract: CompiledDemoToken,
        contractAddress: token.address,
        circuitId: 'mint',
        // A new random nonce for each mint: the nonce and the key make the coin commitment.
        args: [{ bytes: hexToBytes(s.coinPublicKey) }, amount, random32()],
      } as unknown as CallOptions),
    progress,
  );
  return { txId: res.public.txId };
}
