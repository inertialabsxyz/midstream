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
};

const ACTIONS = `subscription ($address: HexEncoded!) {
  contractActions(address: $address, offset: { height: 0 }) {
    __typename
    ... on ContractCall {
      entryPoint
      transaction { hash block { height timestamp } ... on RegularTransaction { identifiers raw zswapStartIndex zswapEndIndex } }
    }
  }
}`;

const hexBytes = (hex: string): Uint8Array => {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(2 * i, 2 * i + 2), 16);
  return out;
};

type Action = {
  __typename: string;
  entryPoint?: string;
  transaction?: { hash: string; block: { height: number; timestamp?: number }; identifiers?: string[]; raw?: string; zswapStartIndex?: number; zswapEndIndex?: number };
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
              const raw = hexBytes(a.transaction.raw);
              calls.push({
                entryPoint: a.entryPoint,
                txId: a.transaction.identifiers?.[0] ?? a.transaction.hash,
                identifiers: a.transaction.identifiers ?? [],
                height: a.transaction.block.height,
                timeMs: a.transaction.block.timestamp,
                tx: Transaction.deserialize('signature', 'proof', 'binding', raw),
                raw,
                zswap: { start: a.transaction.zswapStartIndex ?? -1, end: a.transaction.zswapEndIndex ?? -1 },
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

/** True if the decoded transaction has an output with this commitment. */
const hasOutput = (tx: unknown, commitment: string): boolean => {
  type Offer = { outputs: readonly { commitment: string }[] };
  const t = tx as { guaranteedOffer?: Offer; fallibleOffer?: Map<number, Offer> };
  const offers = [t.guaranteedOffer, ...(t.fallibleOffer?.values() ?? [])].filter((o): o is Offer => o !== undefined);
  return offers.some((o) => o.outputs.some((x) => x.commitment === commitment));
};

type Push = { push: { value: { tag: string; content?: { value: Uint8Array[]; alignment: { tag: string; value?: { tag: string; length?: number } }[] } } } };

/** The bytes of each cell that the public transcript of `entryPoint` in `tx` pushes, padded to their length. */
export const transcriptCells = (tx: unknown, entryPoint: string): Uint8Array[][] => {
  type Call = { entryPoint?: string; guaranteedTranscript?: { program: unknown[] }; fallibleTranscript?: { program: unknown[] } };
  const intents = (tx as { intents?: Map<number, { actions: Call[] }> }).intents;
  const out: Uint8Array[][] = [];
  for (const intent of intents?.values() ?? []) {
    for (const a of intent.actions) {
      if (a.entryPoint !== entryPoint) continue;
      for (const t of [a.guaranteedTranscript, a.fallibleTranscript]) {
        for (const op of t?.program ?? []) {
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
    }
  }
  return out;
};

const eq = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((x, i) => x === b[i]);

/** True if the public transcript of `entryPoint` in `tx` pushes `value` (for example a nullifier). */
export const transcriptHas = (tx: unknown, entryPoint: string, value: Uint8Array): boolean =>
  transcriptCells(tx, entryPoint).some((cells) => cells.some((c) => eq(c, value)));

/**
 * The value `now` of a claim (or cancel), from its public transcript.
 * checkNow has two time checks: blockTimeGte(now), then
 * blockTimeLt(now + maxNowDelay()). Each pushes its time as an 8-byte
 * little-endian cell just before its `lt` operation.
 */
export const callTime = (tx: unknown, entryPoint: 'claim' | 'cancel'): bigint => {
  type Call = { entryPoint?: string; guaranteedTranscript?: { program: unknown[] } };
  const intents = (tx as { intents?: Map<number, { actions: Call[] }> }).intents;
  const times: bigint[] = [];
  for (const intent of intents?.values() ?? []) {
    for (const a of intent.actions) {
      if (a.entryPoint !== entryPoint) continue;
      const ops = a.guaranteedTranscript?.program ?? [];
      ops.forEach((op, i) => {
        if (op !== 'lt') return;
        const prev = ops[i - 1] as Push | undefined;
        const c = prev?.push?.value?.content;
        if (c?.alignment[0]?.value?.tag !== 'bytes' || c.alignment[0].value.length !== 8) throw new Error('Unexpected transcript: no 8-byte time before lt');
        const b = c.value[0]!;
        times.push(b.reduceRight((acc, x) => (acc << 8n) | BigInt(x), 0n));
      });
    }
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
  | { status: 'complete' | 'cancelled'; closedBy: string; claims: number; history: VaultEvent[] };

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
    const spender = calls.find((c) => (c.entryPoint === 'claim' || c.entryPoint === 'cancel') && transcriptHas(c.tx, c.entryPoint, nf));
    if (spender === undefined) throw new Error('The nullifier of the note is spent, but no claim or cancel has it');
    if (spender.entryPoint === 'cancel') {
      // The cancel pays what is released at its `now` minus the claimed amount, and the rest back.
      const released = releasedAt(note, callTime(spender.tx, 'cancel'));
      history.push(eventOf(spender, 'cancel', released - note.claimed, note.total - released));
      return { status: 'cancelled', closedBy: spender.txId, claims, history };
    }
    const now = callTime(spender.tx, 'claim');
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

/** A vault that the chain scan found: the first note, and the current state. */
export type ChainVault = FoundVault & {
  firstCoinIndex: bigint;
  txIdentifiers: string[];
  height: number;
  /** The block time of the createVault transaction (milliseconds). */
  timeMs?: number;
  state: VaultState;
};

/**
 * Finds the vaults of the party `id` from the chain only, and follows each to
 * its current note. Ignores an inbox entry that does not decrypt or verify,
 * that does not have both keys of the party in one role, or that is a payee
 * vault of a token that the party does not accept (see scanInbox).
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
  const out: ChainVault[] = [];
  for (const f of found) {
    const commitment = contractCoinCommitment(f.note.coin, contractAddress);
    const call = calls.find((c) => c.entryPoint === 'createVault' && hasOutput(c.tx, commitment));
    if (call === undefined) throw new Error('No createVault transaction has the coin of a found note');
    const firstCoinIndex = coinIndexInTx(call.tx as never, call.zswap, f.note.coin, contractAddress, call.txId);
    const state = followVault(ledger, calls, contractAddress, { note: f.note, coinIndex: firstCoinIndex });
    state.history.unshift(eventOf(call, 'create', 0n, 0n));
    out.push({ ...f, firstCoinIndex, txIdentifiers: call.identifiers, height: call.height, timeMs: call.timeMs, state });
  }
  return out;
}
