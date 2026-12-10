// The demo shielded token (contracts/demo-token.compact): any user can mint
// it. The private vault needs a shielded token, so this gives one on the
// local devnet and on the test networks. The same calls as
// src/test/demo-token.test.ts.
import { deployContract, submitCallTx } from '@midnight-ntwrk/midnight-js-contracts';
import { rawTokenType } from '@midnight-ntwrk/midnight-js-protocol/v9';
import { encodeRawTokenType } from '@midnight-ntwrk/midnight-js-protocol/v9/compact-runtime';
import { random32 } from '../../../contracts/private-vaults-witnesses.js';
import { CompiledDemoToken, DEMO_TOKEN_DOMAIN, PRIVATE_STATE_ID } from './contracts';
import { type AnyProviders, type CallOptions, type DeployOptions, type Progress, callWithRetry, contractStateData, hexToBytes } from './common';
import type { Session } from './providers';

/** The same 32 bytes as Compact `pad(32, s)`. */
const domainSeparator = (s: string): Uint8Array => {
  const out = new Uint8Array(32);
  out.set(new TextEncoder().encode(s));
  return out;
};

/** The color (token type) of the demo token of the contract at `address`, as hex. */
export const tokenColorHex = (address: string): string => rawTokenType(domainSeparator(DEMO_TOKEN_DOMAIN), address);
export const colorBytes = (hex: string): Uint8Array => encodeRawTokenType(hex);

export async function deployToken(providers: AnyProviders): Promise<string> {
  const deployed = await deployContract(providers, {
    compiledContract: CompiledDemoToken,
    privateStateId: PRIVATE_STATE_ID.demoToken,
    initialPrivateState: {},
  } as unknown as DeployOptions);
  return deployed.deployTxData.public.contractAddress;
}

export async function joinToken(providers: AnyProviders, address: string): Promise<void> {
  await contractStateData(providers, address);
}

/** Mints `amount` of the demo token to the connected wallet. */
export async function mintToSelf(s: Session, providers: AnyProviders, address: string, amount: bigint, progress: Progress) {
  const res = await callWithRetry(
    () =>
      submitCallTx(providers, {
        compiledContract: CompiledDemoToken,
        contractAddress: address,
        circuitId: 'mint',
        args: [{ bytes: hexToBytes(s.coinPublicKey) }, amount, random32()],
        additionalCoinEncPublicKeyMappings: new Map([[s.coinPublicKey, s.encryptionPublicKey]]),
      } as unknown as CallOptions),
    progress,
  );
  return { txId: res.public.txId };
}
