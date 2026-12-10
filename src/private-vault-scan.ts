// Finds the vaults of one party from the chain only (Phase 5).
//
// 1. Read the contract state from the indexer, and scan its inbox with the
//    X25519 key of the party (scanInbox): this gives the first note of each
//    vault for the party.
// 2. Read the createVault calls of the contract from the indexer
//    (subscription `contractActions`), and find the transaction that made the
//    coin of each note. Its `zswapStartIndex` and the position of the coin
//    give the coin `mt_index` (plan.md fact 16, contractCoinMtIndex).
//
// Phase 5 gives only the first note of each vault. Phase 6 follows the later
// notes (after claims).

import { createClient } from 'graphql-ws';
import { WebSocket } from 'ws';
import { ContractState } from '@midnight-ntwrk/midnight-js-protocol/v9/compact-runtime';
import { Transaction, ZswapOutput, decodeShieldedCoinInfo } from '@midnight-ntwrk/midnight-js-protocol/v9';
import type { PublicDataProvider } from '@midnight-ntwrk/midnight-js-types';
import { type EncryptionKeys, type FoundVault, privateVaultsLedger, privateVaultsPureCircuits, scanInbox } from '../contracts/index.js';
import { contractCoinMtIndex } from './test/coins.js';

/** A createVault call, read from the indexer. */
/** `identifiers`: all identifiers of the transaction (one for each intent). */
export type CreateCall = { txId: string; identifiers: string[]; height: number; tx: unknown };

/** A vault that the chain scan found, with the mt_index of its coin. */
/** `spent`: the nullifier of this (first) note is in the ledger. */
export type ChainVault = FoundVault & { coinIndex: bigint; txIdentifiers: string[]; height: number; spent: boolean };

const ACTIONS = `subscription ($address: HexEncoded!) {
  contractActions(address: $address, offset: { height: 0 }) {
    __typename
    ... on ContractCall {
      entryPoint
      transaction { hash block { height } ... on RegularTransaction { identifiers raw } }
    }
  }
}`;

type Action = {
  __typename: string;
  entryPoint?: string;
  transaction?: { hash: string; block: { height: number }; identifiers?: string[]; raw?: string };
};

/**
 * All createVault calls of the contract. The subscription sends the history,
 * then new calls. It stops when no message comes for `idleMs`.
 */
export async function createVaultCalls(indexerWs: string, contractAddress: string, idleMs = 3_000): Promise<CreateCall[]> {
  const client = createClient({ url: indexerWs, webSocketImpl: WebSocket, lazy: true, retryAttempts: 0 });
  const calls: CreateCall[] = [];
  try {
    await new Promise<void>((resolve, reject) => {
      let timer = setTimeout(() => stop(), idleMs * 3);
      const stop = () => {
        unsubscribe();
        resolve();
      };
      const unsubscribe = client.subscribe<{ contractActions: Action }>(
        { query: ACTIONS, variables: { address: contractAddress } },
        {
          next: ({ data, errors }) => {
            if (errors?.length) return reject(new Error(`Indexer: ${errors[0]!.message}`));
            const a = data?.contractActions;
            if (a?.__typename === 'ContractCall' && a.entryPoint === 'createVault' && a.transaction?.raw) {
              const raw = new Uint8Array(Buffer.from(a.transaction.raw, 'hex'));
              calls.push({
                txId: a.transaction.identifiers?.[0] ?? a.transaction.hash,
                identifiers: a.transaction.identifiers ?? [],
                height: a.transaction.block.height,
                tx: Transaction.deserialize('signature', 'proof', 'binding', raw),
              });
            }
            clearTimeout(timer);
            timer = setTimeout(() => stop(), idleMs);
          },
          error: (e) => reject(e instanceof Error ? e : new Error(JSON.stringify(e))),
          complete: () => resolve(),
        },
      );
    });
  } finally {
    await client.dispose();
  }
  return calls;
}

/** The commitment of a coin that the contract owns (hex), as in a transaction output. */
const contractCoinCommitment = (note: FoundVault['note'], contractAddress: string): string =>
  ZswapOutput.newContractOwned(decodeShieldedCoinInfo(note.coin), 0, contractAddress).commitment;

/** True if the decoded transaction has an output with this commitment. */
const hasOutput = (tx: unknown, commitment: string): boolean => {
  type Offer = { outputs: readonly { commitment: string }[] };
  const t = tx as { guaranteedOffer?: Offer; fallibleOffer?: Map<number, Offer> };
  const offers = [t.guaranteedOffer, ...(t.fallibleOffer?.values() ?? [])].filter((o): o is Offer => o !== undefined);
  return offers.some((o) => o.outputs.some((x) => x.commitment === commitment));
};

/**
 * Finds the vaults of the party with `keys` from the chain only, with the
 * mt_index of each vault coin. Ignores an inbox entry that does not decrypt
 * or verify (see scanInbox).
 */
export async function findVaultsOnChain(
  publicDataProvider: PublicDataProvider,
  indexer: { http: string; ws: string },
  contractAddress: string,
  keys: EncryptionKeys,
): Promise<ChainVault[]> {
  const read = await publicDataProvider.queryContractState(contractAddress);
  if (read === null) throw new Error(`No contract at ${contractAddress}`);
  const ledger = privateVaultsLedger(read.contractState.deserialize({ v9: ContractState }).data);
  const found = scanInbox(ledger, keys, contractAddress);
  if (found.length === 0) return [];
  const calls = await createVaultCalls(indexer.ws, contractAddress);
  const out: ChainVault[] = [];
  for (const f of found) {
    const commitment = contractCoinCommitment(f.note, contractAddress);
    const call = calls.find((c) => hasOutput(c.tx, commitment));
    if (call === undefined) throw new Error('No createVault transaction has the coin of a found note');
    const coinIndex = await contractCoinMtIndex(indexer.http, { txId: call.txId, tx: call.tx as never }, f.note.coin, contractAddress);
    const spent = ledger.nullifiers.member(privateVaultsPureCircuits.noteNullifier(f.note.rho, f.note.salt));
    out.push({ ...f, coinIndex, txIdentifiers: call.identifiers, height: call.height, spent });
  }
  return out;
}
