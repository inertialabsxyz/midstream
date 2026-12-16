// Prints how the ledger splits the public transcript of claim and cancel into
// a guaranteed part and a fallible part. It uses partitionTranscripts of
// ledger-v9, the function that midnight-js uses to build a call.
//
// Question: can nullifiers.insert be in the guaranteed part while the time
// checks of checkNow are in the fallible part?

import { randomBytes } from 'node:crypto';
import { describe, it } from 'vitest';
import * as ledger from '@midnightntwrk/ledger-v9';
import { createCircuitContext } from '@midnight-ntwrk/midnight-js-protocol/v9/compact-runtime';
import {
  type Note,
  PrivateVaultsContract,
  createPrivateVaultsPrivateState,
  privateVaultsLedger,
  privateVaultsWitnesses,
  sealNote,
} from '../../contracts';
import { simCoin } from './coins.js';
import { Sim } from './sim.js';

const bytes32 = () => new Uint8Array(randomBytes(32));
const party = () => ({ coinKey: { bytes: bytes32() }, encKey: bytes32() });

const T0 = 1_800_000_000n;
const START = T0 + 100n;
const END = START + 1000n;
const TOTAL = 1000n;
const COLOR = bytes32();

const newNote = (): Note => ({
  coin: simCoin(TOTAL, COLOR),
  total: TOTAL,
  claimed: 0n,
  start: START,
  end: END,
  payee: party(),
  depositor: party(),
  rho: bytes32(),
  salt: bytes32(),
});

type TraceEntry = {
  circuitId: string;
  initialQueryContext: { state: { state: { encode(): unknown } }; address: string; block: unknown; effects: unknown };
  finalQueryContext: { comIndices: Map<unknown, unknown> };
  publicTranscript: unknown[];
  commCommData?: { commComm: unknown };
};

/** Runs one circuit as Sim.call does, and gives its call trace. */
const trace = async (sim: Sim<PrivateVaultsContract<never>, unknown, unknown>, circuit: string, args: unknown[], time: bigint) => {
  const s = sim as unknown as { state: unknown; caller: string; privateState: unknown; contract: { impureCircuits: Record<string, (...a: unknown[]) => Promise<{ context: { callProofDataTrace: TraceEntry[] } }>> } };
  const context = createCircuitContext({
    circuitId: circuit,
    contractAddress: sim.address,
    coinPublicKeyOrZswapState: s.caller,
    contractState: s.state as never,
    privateState: s.privateState,
    time: Number(time),
  });
  const out = await s.contract.impureCircuits[circuit](context, ...args);
  return out.context.callProofDataTrace;
};

/** The same steps as partitionAllTranscripts in compact-js (executable.js). */
const partition = (entries: TraceEntry[]) =>
  ledger.partitionTranscripts(partitionPre(entries), ledger.LedgerParameters.initialParameters());

const partitionPre = (entries: TraceEntry[]) =>
  entries.map((e) => {
    const q = new ledger.QueryContext(
      new ledger.ChargedState(ledger.StateValue.decode(e.initialQueryContext.state.state.encode() as never)),
      e.initialQueryContext.address,
    );
    (q as unknown as { block: unknown }).block = e.initialQueryContext.block;
    (q as unknown as { effects: unknown }).effects = e.initialQueryContext.effects;
    const ctx = Array.from(e.finalQueryContext.comIndices).reduce(
      (c, [k, v]) => c.insertCommitment(k as never, v as never),
      q,
    );
    return new ledger.PreTranscript(ctx, [...e.publicTranscript] as never, e.commCommData?.commComm as never);
  });

const show = (op: unknown): string => JSON.stringify(op, (_k, v) => (typeof v === 'bigint' ? `${v}n` : v instanceof Uint8Array ? `0x${Buffer.from(v).toString('hex').slice(0, 8)}…` : v));

const report = (name: string, entries: TraceEntry[]) => {
  const [[g, f]] = partition(entries);
  const all = entries[0].publicTranscript.length;
  console.log(`\n=== ${name}: ${all} ops in the full transcript`);
  console.log(`guaranteed: ${g?.program.length ?? 0} ops, gas ${show(g?.gas)}`);
  console.log(`fallible:   ${f?.program.length ?? 0} ops, gas ${show(f?.gas)}`);
  for (const [part, t] of [['G', g], ['F', f]] as const) {
    t?.program.forEach((op, i) => console.log(`${part} ${String(i).padStart(3)} ${show(op)}`));
  }
};

describe('transcript split', () => {
  for (const circuit of ['claim', 'cancel'] as const) {
    it(circuit, async () => {
      const sim = await Sim.deploy({
        contract: new PrivateVaultsContract(privateVaultsWitnesses),
        ledger: privateVaultsLedger,
        privateState: createPrivateVaultsPrivateState(),
      });
      const note = newNote();
      await sim.at(T0).call('createVault', note, sealNote(note, sim.address));
      sim.privateState = createPrivateVaultsPrivateState(note, 7n);
      const t = START + 500n;
      const entries = await trace(sim as never, circuit, [t], t);
      report(circuit, entries);

      // Make the transaction larger (more wallet coins) until the ledger
      // must move a part of the transcript to the fallible part.
      const params = ledger.LedgerParameters.initialParameters();
      const pre = () => partitionPre(entries);
      const base = ledger.TransactionShape.forCalls(pre(), params);
      console.log(`default shape: ${base.toString(true)}`);
      for (const n of [1, 2, 5, 10, 20, 50, 100, 200, 400]) {
        const shape = ledger.TransactionShape.forCalls(pre(), params);
        shape.zswapInputs += n;
        shape.zswapOutputs += n;
        let res;
        try {
          res = ledger.partitionTranscripts(pre(), params, shape);
        } catch (e) {
          console.log(`+${n} zswap inputs/outputs: partition fails: ${String(e).slice(0, 160)}`);
          break;
        }
        const [[g, f]] = res;
        console.log(`+${n} zswap inputs/outputs: guaranteed ${g?.program.length ?? 0} ops, fallible ${f?.program.length ?? 0} ops`);
        if (f && f.program.length > 0) {
          console.log('first fallible ops:');
          f.program.slice(0, 12).forEach((op, i) => console.log(`F ${String(i).padStart(3)} ${show(op)}`));
          break;
        }
      }
    });
  }
});
