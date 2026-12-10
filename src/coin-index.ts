// The Zswap Merkle tree index (`mt_index`) of a coin that a transaction made
// for a contract (plan.md fact 16).
//
// The commitments of a transaction go into the tree in sequence from its
// `zswapStartIndex`. Thus the index is that start plus the position of the
// coin in `treeCommitments`. The position is found by commitment, because the
// change output of the wallet can be first.
//
// This module does no network call. The caller gives the zswap start and end
// index of the transaction (from the indexer). The chain scan gets them for
// all calls of the contract in one subscription, so that it does not show the
// indexer which transaction is of interest (THREAT-MODEL.md, 3.3).

import { type ContractAddress, decodeShieldedCoinInfo } from '@midnight-ntwrk/midnight-js-protocol/v9/compact-runtime';
import { Transaction, ZswapOutput } from '@midnight-ntwrk/midnight-js-protocol/v9';

/** A coin as a circuit takes it: the Compact type `ShieldedCoinInfo`. */
export type ShieldedCoinArg = { nonce: Uint8Array; color: Uint8Array; value: bigint };

type Offer = { outputs: readonly { commitment: string }[]; transients?: readonly { commitment: string }[] };
/** The part of a decoded ledger transaction that this module reads. */
export type WithOutputs = { guaranteedOffer?: Offer; fallibleOffer?: Map<number, Offer> };
/** A decoded ledger transaction, or a midnight-js 5 handle that decodes to one. */
export type TxOutputs = WithOutputs | { deserialize(decoders: { v9: typeof Transaction }): unknown };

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
export const treeCommitments = (tx: TxOutputs): string[] => {
  const decoded = ('deserialize' in tx ? tx.deserialize({ v9: Transaction }) : tx) as WithOutputs;
  const offers: Offer[] = [];
  if (decoded.guaranteedOffer) offers.push(decoded.guaranteedOffer);
  for (const [, offer] of [...(decoded.fallibleOffer ?? new Map<number, Offer>())].sort(([a], [b]) => a - b)) {
    offers.push(offer);
  }
  return offers.flatMap((o) => [...o.outputs, ...(o.transients ?? [])].map((x) => x.commitment));
};

/** The commitment (hex) of `coin` as an output to the contract at `contractAddress`. */
export const contractCoinCommitment = (coin: ShieldedCoinArg, contractAddress: ContractAddress): string =>
  ZswapOutput.newContractOwned(decodeShieldedCoinInfo(coin), 0, contractAddress).commitment;

/**
 * The mt_index of `coin`, an output of `tx` to `contractAddress`. `zswap` is
 * the start and end index of the transaction in the commitment tree. Use it
 * only for a transaction that succeeded entirely: if a fallible segment fails,
 * its commitments are not in the tree.
 */
export function coinIndexInTx(
  tx: TxOutputs,
  zswap: { start: number; end: number },
  coin: ShieldedCoinArg,
  contractAddress: ContractAddress,
  txId = 'the transaction',
): bigint {
  const commitments = treeCommitments(tx);
  const position = commitments.indexOf(contractCoinCommitment(coin, contractAddress));
  if (position < 0) throw new Error(`${txId} has no output for that coin to ${contractAddress}`);
  if (zswap.end - zswap.start !== commitments.length) {
    throw new Error(`${txId}: the indexer has ${zswap.end - zswap.start} commitments (${zswap.start} to ${zswap.end}), the transaction has ${commitments.length}`);
  }
  return BigInt(zswap.start + position);
}
