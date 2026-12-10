// Shielded coin helpers for the tests.
//
// Copied from examples/private-tip-jar/src/test/coins.ts in midnight-examples
// (packages/coins/src/coins.ts), and changed to the package scope of this
// repository (@midnight-ntwrk, midnight-js 5.0.0).
//
// A circuit that takes a shielded coin declares a `ShieldedCoinInfo` argument
// { nonce, color, value } and calls `receiveShielded` on it. This argument is
// not a coin of the wallet. It is a NEW coin that the transaction makes for
// the contract. The wallet pays for it from its own coins and makes change.
// Thus the argument comes from `freshCoin(color, value)`, with a random nonce.
// Never copy the nonce of a wallet coin into it (plan.md fact 13).

import { randomBytes } from 'node:crypto';
import {
  type ContractAddress,
  decodeShieldedCoinInfo,
  encodeCoinPublicKey,
  encodeRawTokenType,
  encodeShieldedCoinInfo,
} from '@midnight-ntwrk/midnight-js-protocol/v9/compact-runtime';
import { createShieldedCoinInfo, rawTokenType, Transaction, ZswapOutput } from '@midnight-ntwrk/midnight-js-protocol/v9';

/** A coin as a circuit takes it: the Compact type `ShieldedCoinInfo`. */
export type ShieldedCoinArg = { nonce: Uint8Array; color: Uint8Array; value: bigint };

/** A token color in two forms: `hex` for the wallet, `bytes` for circuits. */
export type TokenColor = { hex: string; bytes: Uint8Array };

/** The part of the wallet facade state that these helpers read. */
export interface ShieldedStateView {
  shielded: {
    /** Spendable balance for each token color (hex). */
    balances: Record<string, bigint>;
    /** Spendable coins. `type` and `nonce` are hex. */
    availableCoins: readonly { coin: { type: string; nonce: string; value: bigint } }[];
  };
}

/** What the helpers need from a wallet provider. MidnightWalletProvider has it. */
export interface CoinWallet {
  wallet: { waitForSyncedState(): Promise<ShieldedStateView> };
  /** Hex coin public key. */
  getCoinPublicKey(): string;
  /** Hex encryption public key. */
  getEncryptionPublicKey(): string;
}

const fromHex = (h: string): Uint8Array => Uint8Array.from(Buffer.from(h, 'hex'));
const colorHex = (color: TokenColor | string): string => (typeof color === 'string' ? color : color.hex);

/**
 * The same 32 bytes as Compact `pad(32, s)`: UTF-8, with zeros on the right.
 */
export function domainSeparator(s: string): Uint8Array {
  const utf8 = new TextEncoder().encode(s);
  if (utf8.length > 32) throw new Error(`domain separator '${s}' has ${utf8.length} bytes; pad(32, …) takes 32 or less`);
  const out = new Uint8Array(32);
  out.set(utf8);
  return out;
}

/**
 * The color of the token that a contract mints with `domain`:
 * hash(domain separator, address of the minting contract).
 */
export function tokenColor(domain: string | Uint8Array, contractAddress: ContractAddress): TokenColor {
  const hex = rawTokenType(typeof domain === 'string' ? domainSeparator(domain) : domain, contractAddress);
  return { hex, bytes: encodeRawTokenType(hex) };
}

/**
 * The spendable coins of `color` in the wallet, in circuit argument form.
 * Use them to read nonces (for privacy tests). Do not give one to a circuit
 * that calls `receiveShielded`: use `freshCoin`.
 */
export async function shieldedCoins(w: CoinWallet, color: TokenColor | string): Promise<ShieldedCoinArg[]> {
  const hex = colorHex(color);
  const bytes = encodeRawTokenType(hex);
  const state = await w.wallet.waitForSyncedState();
  return state.shielded.availableCoins
    .filter((c) => c.coin.type === hex)
    .map((c) => ({ nonce: fromHex(c.coin.nonce), color: bytes, value: c.coin.value }));
}

/**
 * The argument for a circuit that calls `receiveShielded`: a new coin of
 * `value` with a random nonce (`createShieldedCoinInfo` in the ledger package).
 * The wallet pays for it when it balances the transaction.
 */
export function freshCoin(color: TokenColor | string, value: bigint): ShieldedCoinArg {
  return encodeShieldedCoinInfo(createShieldedCoinInfo(colorHex(color), value));
}

/** The Zswap offers of a transaction. */
type Offer = { outputs: readonly { commitment: string }[]; transients: readonly { commitment: string }[] };
type WithOutputs = { guaranteedOffer?: Offer; fallibleOffer?: Map<number, Offer> };

/**
 * The part of a finalized transaction that `contractCoinMtIndex` reads. In
 * midnight-js 5.0.0, `tx` is a handle (`LedgerTransaction`), and you read it
 * with `deserialize({ v9: Transaction })`. A decoded ledger transaction is
 * also accepted.
 */
export interface TxWithOutputs {
  txId: string;
  tx: WithOutputs | { deserialize(decoders: { v9: typeof Transaction }): unknown };
}

/**
 * The coin commitments of a transaction, in the sequence that the ledger adds
 * them to the commitment tree: the guaranteed offer first, then the fallible
 * offers in ascending segment id. In each offer: the outputs, then the
 * transients (midnight-ledger spec/zswap.md, "Offers";
 * spec/transaction-format.md, section 4).
 *
 * midnight-js puts a coin in a fallible offer when the fallible part of the
 * call transcript claims it. A heavy transcript (for example, a Merkle tree
 * insert) gets a fallible part.
 */
const treeCommitments = (tx: TxWithOutputs['tx']): string[] => {
  const decoded = ('deserialize' in tx ? tx.deserialize({ v9: Transaction }) : tx) as WithOutputs;
  const offers: Offer[] = [];
  if (decoded.guaranteedOffer) offers.push(decoded.guaranteedOffer);
  for (const [, offer] of [...(decoded.fallibleOffer ?? new Map<number, Offer>())].sort(([a], [b]) => a - b)) {
    offers.push(offer);
  }
  return offers.flatMap((o) => [...o.outputs, ...(o.transients ?? [])].map((x) => x.commitment));
};

/**
 * The Zswap Merkle tree index (`mt_index`) of `coin`, a coin that `tx` made
 * for the contract at `contractAddress`. The commitments of a transaction go
 * into the tree in sequence from its `zswapStartIndex` (from the indexer).
 * Thus the index is that start plus the position of the coin in
 * `treeCommitments`. The position is found by commitment, because the change
 * output of the wallet can be first (plan.md fact 16). The function makes sure
 * that the number of commitments is `zswapEndIndex - zswapStartIndex`.
 *
 * Use it only for a transaction that succeeded entirely. If a fallible
 * segment fails, its commitments are not in the tree.
 */
export async function contractCoinMtIndex(
  indexerUri: string,
  tx: TxWithOutputs,
  coin: ShieldedCoinArg,
  contractAddress: ContractAddress,
): Promise<bigint> {
  const expected = ZswapOutput.newContractOwned(decodeShieldedCoinInfo(coin), 0, contractAddress).commitment;
  const commitments = treeCommitments(tx.tx);
  const position = commitments.indexOf(expected);
  if (position < 0) throw new Error(`Transaction ${tx.txId} has no output for that coin to ${contractAddress}`);
  const query = `query ($id: HexEncoded!) { transactions(offset: { identifier: $id }) {
    ... on RegularTransaction { zswapStartIndex zswapEndIndex } } }`;
  const res = await fetch(indexerUri, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ query, variables: { id: tx.txId } }),
  });
  if (!res.ok) throw new Error(`Indexer query failed: HTTP ${res.status}`);
  const body = (await res.json()) as {
    data?: { transactions?: { zswapStartIndex?: number; zswapEndIndex?: number }[] };
    errors?: { message: string }[];
  };
  if (body.errors?.length) throw new Error(`Indexer query failed: ${body.errors[0]!.message}`);
  const start = body.data?.transactions?.[0]?.zswapStartIndex;
  const end = body.data?.transactions?.[0]?.zswapEndIndex;
  if (start === undefined || end === undefined) throw new Error(`The indexer has no zswap index for tx ${tx.txId}`);
  if (end - start !== commitments.length) {
    throw new Error(`Tx ${tx.txId}: the indexer has ${end - start} commitments (${start} to ${end}), the transaction has ${commitments.length}`);
  }
  return BigInt(start + position);
}

/** The spendable balance of `color` in the wallet (0n if none). */
export async function shieldedBalance(w: CoinWallet, color: TokenColor | string): Promise<bigint> {
  const state = await w.wallet.waitForSyncedState();
  return state.shielded.balances[colorHex(color)] ?? 0n;
}

/**
 * Polls until the balance of `color` is `until` (or `until(balance)` is
 * true), and gives the balance. A coin that a transaction sends to a wallet
 * comes some seconds after the transaction is accepted.
 */
export async function waitForShieldedBalance(
  w: CoinWallet,
  color: TokenColor | string,
  until: bigint | ((balance: bigint) => boolean),
  opts: { timeoutMs?: number; pollMs?: number; logger?: { info(msg: string): void } } = {},
): Promise<bigint> {
  const done = typeof until === 'bigint' ? (b: bigint) => b === until : until;
  const { timeoutMs = 300_000, pollMs = 2_000, logger } = opts;
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const balance = await shieldedBalance(w, color);
    if (done(balance)) return balance;
    if (Date.now() >= deadline) {
      throw new Error(
        `Balance of ${colorHex(color).slice(0, 16)}… is ${balance}` +
          (typeof until === 'bigint' ? `, not ${until},` : '') +
          ` after ${Math.round(timeoutMs / 1000)} s`,
      );
    }
    logger?.info(`Wait for the balance of ${colorHex(color).slice(0, 16)}… (now ${balance})`);
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }
}

/** The wallet as a mint or send recipient: the `ZswapCoinPublicKey` argument { bytes }. */
export function recipientOf(w: CoinWallet): { bytes: Uint8Array } {
  return { bytes: encodeCoinPublicKey(w.getCoinPublicKey()) };
}

/**
 * `additionalCoinEncPublicKeyMappings` for a call that makes coins for other
 * wallets (plan.md fact 18): encryption key for each coin public key.
 */
export function encryptionKeys(...recipients: CoinWallet[]): Map<string, string> {
  return new Map(recipients.map((w) => [w.getCoinPublicKey(), w.getEncryptionPublicKey()]));
}

/** A new random nonce for a mint. The caller must make it (the circuit cannot). */
export function mintNonce(): Uint8Array {
  return new Uint8Array(randomBytes(32));
}

/**
 * An invented coin for an in-memory (Sim) test. Sim does not check that a
 * coin exists or is paid for, so any nonce is correct. On the devnet, use
 * `freshCoin`.
 */
export function simCoin(value: bigint, color: Uint8Array, nonce: Uint8Array = mintNonce()): ShieldedCoinArg {
  return { nonce, color, value };
}
