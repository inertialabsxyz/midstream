// Finds the vaults of one party from the chain only (Phases 5 and 6).
//
// 1. Read the contract state from the indexer, and scan its inbox with the
//    identity of the party (scanInbox: its X25519 key, its coin key, and the
//    token colors that it accepts as a payee): this gives the first note of
//    each vault for the party.
// 2. Read all calls of the contract from the indexer (subscription
//    `contractActions`), with the zswap start and end index of each
//    transaction, and find the createVault call that made the coin of each
//    note. The start index and the position of the coin give the coin
//    `mt_index` (plan.md fact 16, src/coin-index.ts). The scan asks for all
//    calls, so it does not show the indexer which vault is of interest.
//
// 3. (Phase 6, plan.md 4.5) Follow each vault from its first note: when the
//    nullifier of the note is spent, find the call that spent it. After a
//    cancel, or a claim of the rest, the vault is closed. After a claim, read
//    `now` from its public transcript, calculate the next note
//    (noteAfterClaim), check that its commitment is a leaf of the note tree, and find
//    the mt_index of the change coin in the claim transaction.

//
// This module has no Node.js imports, because the browser DApp uses it too.
// It uses the global WebSocket (the browser, Node.js 22 or later, or the
// tests that set globalThis.WebSocket).

import { createClient } from 'graphql-ws';
import { ContractState } from '@midnight-ntwrk/midnight-js-protocol/v9/compact-runtime';
import { Transaction } from '@midnight-ntwrk/midnight-js-protocol/v9';
import type { PublicDataProvider } from '@midnight-ntwrk/midnight-js-types';
import {
  type Note,
  ledger as privateVaultsLedger,
  pureCircuits as privateVaultsPureCircuits,
} from '../contracts/managed/private-vaults/contract/index.js';
import { type FoundVault, type ScanIdentity, scanInbox } from '../contracts/private-vaults-delivery.js';
import { noteAfterClaim, nullifierOf, releasedAt } from '../contracts/private-vaults-tracking.js';
import { coinIndexInTx, contractCoinCommitment } from './coin-index.js';

/**
 * A call of the vault contract, read from the indexer. `identifiers`: all
 * identifiers of the transaction (one for each intent).
 */
export type VaultCall = {
  entryPoint: string;
  txId: string;
  identifiers: string[];
  height: number;
  /** The block time in milliseconds since the Unix epoch (undefined if the indexer does not give it). */
  timeMs?: number;
  tx: unknown;
  raw: Uint8Array;
  /** The zswap start and end index of the transaction in the commitment tree. */
  zswap: { start: number; end: number };
  /**
   * The segment ids whose fallible part failed (empty if the transaction
   * succeeded entirely). The ledger did not apply the fallible transcript or
   * the fallible offer of these segments.
   */
  failedSegments: number[];
};

const ACTIONS = `subscription ($address: HexEncoded!) {
  contractActions(address: $address, offset: { height: 0 }) {
    __typename
    ... on ContractCall {
      entryPoint
      transaction { hash block { height timestamp } ... on RegularTransaction { identifiers raw zswapStartIndex zswapEndIndex transactionResult { status segments { id success } } } }
    }
  }
}`;

const hexBytes = (hex: string): Uint8Array => {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(2 * i, 2 * i + 2), 16);
  return out;
};

/** The result of a transaction, as the indexer gives it. */
export type TxResult = { status: string; segments?: readonly { id: number; success: boolean }[] | null };

type Action = {
  __typename: string;
  entryPoint?: string;
  transaction?: {
    hash: string;
    block: { height: number; timestamp?: number };
    identifiers?: string[];
    raw?: string;
    zswapStartIndex?: number;
    zswapEndIndex?: number;
    transactionResult?: TxResult | null;
  };
};

/**
 * The segment ids whose fallible part failed, from the result of a
 * transaction. Undefined if the transaction failed entirely: the ledger did
 * not apply it. Throws if the indexer gives no result, or a result that this
 * function does not know, because then the scan cannot know what the ledger
 * applied.
 */
export const failedSegmentsOf = (result: TxResult | null | undefined, txId = 'the transaction'): number[] | undefined => {
  switch (result?.status) {
    case 'SUCCESS':
      return [];
    case 'FAILURE':
      return undefined;
    case 'PARTIAL_SUCCESS':
      if (!result.segments) throw new Error(`${txId}: partial success, but the indexer gives no segments`);
      return result.segments.filter((x) => !x.success).map((x) => x.id);
    default:
      throw new Error(`${txId}: unknown transaction result ${JSON.stringify(result?.status)}`);
  }
};

/**
 * All calls of the contract, in chain order. The subscription sends the
 * history, then new calls. It stops when no message comes for `idleMs`.
 */
export async function vaultCalls(
  indexerWs: string,
  contractAddress: string,
  idleMs = 3_000,
  webSocketImpl: unknown = globalThis.WebSocket,
): Promise<VaultCall[]> {
  if (webSocketImpl === undefined) throw new Error('No WebSocket implementation: set globalThis.WebSocket');
  const client = createClient({ url: indexerWs, webSocketImpl, lazy: true, retryAttempts: 0 });
  const calls: VaultCall[] = [];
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
            if (a?.__typename === 'ContractCall' && a.entryPoint !== undefined && a.transaction?.raw) {
              let failedSegments: number[] | undefined;
              try {
                failedSegments = failedSegmentsOf(a.transaction.transactionResult, a.transaction.hash);
              } catch (e) {
                return reject(e);
              }
              // A transaction that failed entirely changed nothing: ignore it.
              const raw = hexBytes(a.transaction.raw);
              if (failedSegments !== undefined) calls.push({
                entryPoint: a.entryPoint,
                txId: a.transaction.identifiers?.[0] ?? a.transaction.hash,
                identifiers: a.transaction.identifiers ?? [],
                height: a.transaction.block.height,
                timeMs: a.transaction.block.timestamp,
                tx: Transaction.deserialize('signature', 'proof', 'binding', raw),
                raw,
                zswap: { start: a.transaction.zswapStartIndex ?? -1, end: a.transaction.zswapEndIndex ?? -1 },
                failedSegments,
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

/**
 * True if the decoded transaction has an output with this commitment. Ignores
 * the fallible offers of `failedSegments`: the ledger did not apply them.
 */
const hasOutput = (tx: unknown, commitment: string, failedSegments: readonly number[] = []): boolean => {
  type Offer = { outputs: readonly { commitment: string }[] };
  const t = tx as { guaranteedOffer?: Offer; fallibleOffer?: Map<number, Offer> };
  const fallible = [...(t.fallibleOffer ?? new Map<number, Offer>())].filter(([id]) => !failedSegments.includes(id)).map(([, o]) => o);
  const offers = [t.guaranteedOffer, ...fallible].filter((o): o is Offer => o !== undefined);
  return offers.some((o) => o.outputs.some((x) => x.commitment === commitment));
};

type Push = { push: { value: { tag: string; content?: { value: Uint8Array[]; alignment: { tag: string; value?: { tag: string; length?: number } }[] } } } };

/**
 * The programs of the public transcripts of `entryPoint` in `tx` that the
 * ledger applied: for each call, the guaranteed transcript, then the fallible
 * transcript. The key of an intent is its segment id. If the fallible part of
 * a segment in `failedSegments` failed, its fallible transcripts are not
 * applied, so this function ignores them.
 */
const appliedPrograms = (tx: unknown, entryPoint: string, failedSegments: readonly number[]): unknown[][] => {
  type Call = { entryPoint?: string; guaranteedTranscript?: { program: unknown[] }; fallibleTranscript?: { program: unknown[] } };
  const intents = (tx as { intents?: Map<number, { actions: Call[] }> }).intents;
  const out: unknown[][] = [];
  for (const [segment, intent] of intents ?? []) {
    for (const a of intent.actions) {
      if (a.entryPoint !== entryPoint) continue;
      out.push(a.guaranteedTranscript?.program ?? []);
      if (!failedSegments.includes(segment)) out.push(a.fallibleTranscript?.program ?? []);
    }
  }
  return out;
};

/**
 * The bytes of each cell that the applied public transcript of `entryPoint`
 * in `tx` pushes, padded to their length (see appliedPrograms).
 */
export const transcriptCells = (tx: unknown, entryPoint: string, failedSegments: readonly number[] = []): Uint8Array[][] => {
  const out: Uint8Array[][] = [];
  for (const program of appliedPrograms(tx, entryPoint, failedSegments)) {
    for (const op of program) {
      if (typeof op !== 'object' || op === null || !('push' in op)) {
        out.push([]); // keeps the position of a non-push op (for claimTime)
        continue;
      }
      const v = (op as Push).push.value;
      if (v.tag !== 'cell' || v.content === undefined) {
        out.push([]);
        continue;
      }
      out.push(
        // The ledger drops the trailing zero bytes of a value; put them back.
        v.content.value.map((x, k) => {
          const a = v.content!.alignment[k]?.value;
          const len = a?.tag === 'bytes' && a.length !== undefined ? Math.max(a.length, x.length) : x.length;
          const b = new Uint8Array(len);
          b.set(x);
          return b;
        }),
      );
    }
  }
  return out;
};

const eq = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((x, i) => x === b[i]);

/** True if the applied public transcript of `entryPoint` in `tx` pushes `value` (for example a nullifier). */
export const transcriptHas = (tx: unknown, entryPoint: string, value: Uint8Array, failedSegments: readonly number[] = []): boolean =>
  transcriptCells(tx, entryPoint, failedSegments).some((cells) => cells.some((c) => eq(c, value)));

/**
 * The value `now` of a claim (or cancel), from its public transcript.
 * checkNow has two time checks: blockTimeGte(now), then
 * blockTimeLt(now + maxNowDelay()). Each pushes its time as an 8-byte
 * little-endian cell just before its `lt` operation.
 *
 * midnight-js can put some or all operations of a call in the fallible
 * transcript. Thus this function reads the guaranteed transcript, then the
 * fallible transcript, as transcriptCells does, and ignores the fallible
 * transcript of a segment in `failedSegments`. It reads each part
 * separately, so the operation before an `lt` is always in the same part.
 */
export const callTime = (tx: unknown, entryPoint: 'claim' | 'cancel', failedSegments: readonly number[] = []): bigint => {
  const times: bigint[] = [];
  for (const ops of appliedPrograms(tx, entryPoint, failedSegments)) {
    ops.forEach((op, i) => {
      if (op !== 'lt') return;
      const prev = ops[i - 1] as Push | undefined;
      const c = prev?.push?.value?.content;
      if (c?.alignment[0]?.value?.tag !== 'bytes' || c.alignment[0].value.length !== 8) throw new Error('Unexpected transcript: no 8-byte time before lt');
      const b = c.value[0]!;
      times.push(b.reduceRight((acc, x) => (acc << 8n) | BigInt(x), 0n));
    });
  }
  const delay = privateVaultsPureCircuits.maxNowDelay();
  if (times.length !== 2 || times[1] !== times[0]! + delay) {
    throw new Error(`Expected the time checks [now, now + ${delay}] in the ${entryPoint} transcript, found [${times.join(', ')}]`);
  }
  return times[0]!;
};

/**
 * One step in the life of a vault. `toPayee`: the amount that the step paid
 * to the payee. `toDepositor`: the amount that a cancel paid back to the
 * depositor. A create pays nothing: it locks `total`.
 */
export type VaultEvent = {
  kind: 'create' | 'claim' | 'cancel';
  txId: string;
  height: number;
  timeMs?: number;
  toPayee: bigint;
  toDepositor: bigint;
};

/** The state of a vault, followed from its first note. `history`: the claims and the cancel, in chain order. */
export type VaultState =
  | { status: 'open'; note: Note; coinIndex: bigint; claims: number; history: VaultEvent[] }
  | { status: 'complete' | 'cancelled'; closedBy: string; claims: number; history: VaultEvent[] }
  /**
   * The scan found the vault in the inbox, but could not follow it on the
   * chain. `reason` tells why. The scan keeps the vault in the list, so that
   * one bad vault does not stop the scan of the other vaults.
   */
  | { status: 'unreadable'; reason: string; claims: number; history: VaultEvent[] };

const eventOf = (c: VaultCall, kind: VaultEvent['kind'], toPayee: bigint, toDepositor: bigint): VaultEvent => ({
  kind,
  txId: c.txId,
  height: c.height,
  timeMs: c.timeMs,
  toPayee,
  toDepositor,
});

/**
 * Follows a vault from its first note to its current state, with only public
 * data. Throws if the chain does not agree with the calculated notes.
 */
export function followVault(
  ledger: ReturnType<typeof privateVaultsLedger>,
  calls: VaultCall[],
  contractAddress: string,
  first: { note: Note; coinIndex: bigint },
): VaultState {
  let note = first.note;
  let coinIndex = first.coinIndex;
  let claims = 0;
  const history: VaultEvent[] = [];
  for (;;) {
    const nf = nullifierOf(note);
    if (!ledger.nullifiers.member(nf)) return { status: 'open', note, coinIndex, claims, history };
    const spender = calls.find((c) => (c.entryPoint === 'claim' || c.entryPoint === 'cancel') && transcriptHas(c.tx, c.entryPoint, nf, c.failedSegments));
    if (spender === undefined) throw new Error('The nullifier of the note is spent, but no claim or cancel has it');
    if (spender.entryPoint === 'cancel') {
      // The cancel pays what is released at its `now` minus the claimed amount, and the rest back.
      const released = releasedAt(note, callTime(spender.tx, 'cancel', spender.failedSegments));
      history.push(eventOf(spender, 'cancel', released - note.claimed, note.total - released));
      return { status: 'cancelled', closedBy: spender.txId, claims, history };
    }
    const now = callTime(spender.tx, 'claim', spender.failedSegments);
    const next = noteAfterClaim(note, now);
    claims += 1;
    history.push(eventOf(spender, 'claim', releasedAt(note, now) - note.claimed, 0n));
    if (next === undefined) return { status: 'complete', closedBy: spender.txId, claims, history };
    const commitment = privateVaultsPureCircuits.noteCommitment(next);
    // The commitment hides rho and salt, so only a party can make it: if it is
    // a leaf, the calculated note is the note that the claim inserted. (The
    // tree insert does not push the commitment itself in the transcript.)
    if (ledger.notes.findPathForLeaf(commitment) === undefined) {
      throw new Error('The calculated next note is not in the note tree');
    }
    coinIndex = coinIndexInTx(spender.tx as never, spender.zswap, next.coin, contractAddress, spender.txId);
    note = next;
  }
}

/**
 * A vault that the chain scan found: the first note, and the current state.
 * If the scan found no createVault call for the note (state `unreadable`),
 * `firstCoinIndex` is -1n, `txIdentifiers` is empty and `height` is 0.
 */
export type ChainVault = FoundVault & {
  firstCoinIndex: bigint;
  txIdentifiers: string[];
  height: number;
  /** The block time of the createVault transaction (milliseconds). */
  timeMs?: number;
  state: VaultState;
};

/**
 * One vault of the scan: finds the createVault call of the first note `f`,
 * and follows the vault to its current note. Does not throw: if it cannot
 * follow the vault, it gives the state `unreadable` with the reason.
 */
export function chainVaultOf(
  ledger: ReturnType<typeof privateVaultsLedger>,
  calls: VaultCall[],
  contractAddress: string,
  f: FoundVault,
): ChainVault {
  const commitment = contractCoinCommitment(f.note.coin, contractAddress);
  const call = calls.find((c) => c.entryPoint === 'createVault' && hasOutput(c.tx, commitment, c.failedSegments));
  if (call === undefined) {
    const reason = 'No createVault transaction has the coin of this note';
    console.warn(`Vault scan: ${reason}`);
    return { ...f, firstCoinIndex: -1n, txIdentifiers: [], height: 0, state: { status: 'unreadable', reason, claims: 0, history: [] } };
  }
  const created = eventOf(call, 'create', 0n, 0n);
  let firstCoinIndex = -1n;
  let state: VaultState;
  try {
    firstCoinIndex = coinIndexInTx(call.tx as never, call.zswap, f.note.coin, contractAddress, call.txId);
    state = followVault(ledger, calls, contractAddress, { note: f.note, coinIndex: firstCoinIndex });
    state.history.unshift(created);
  } catch (e) {
    const reason = e instanceof Error ? e.message : String(e);
    console.warn(`Vault scan: cannot follow the vault made in ${call.txId}: ${reason}`);
    state = { status: 'unreadable', reason, claims: 0, history: [created] };
  }
  return { ...f, firstCoinIndex, txIdentifiers: call.identifiers, height: call.height, timeMs: call.timeMs, state };
}

/**
 * Finds the vaults of the party `id` from the chain only, and follows each to
 * its current note. Ignores an inbox entry that does not decrypt or verify,
 * that does not have both keys of the party in one role, or that is a payee
 * vault of a token that the party does not accept (see scanInbox).
 *
 * If the scan cannot follow one vault (no createVault call, or the chain does
 * not agree with the calculated notes), it gives that vault the state
 * `unreadable` and continues with the next vault. One vault does not make it throw.
 */
export async function findVaultsOnChain(
  publicDataProvider: PublicDataProvider,
  indexerWs: string,
  contractAddress: string,
  id: ScanIdentity,
): Promise<ChainVault[]> {
  const read = await publicDataProvider.queryContractState(contractAddress);
  if (read === null) throw new Error(`No contract at ${contractAddress}`);
  const ledger = privateVaultsLedger(read.contractState.deserialize({ v9: ContractState }).data);
  const found = scanInbox(ledger, id, contractAddress);
  if (found.length === 0) return [];
  const calls = await vaultCalls(indexerWs, contractAddress);
  return found.map((f) => chainVaultOf(ledger, calls, contractAddress, f));
}
