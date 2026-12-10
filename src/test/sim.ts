// In-memory harness for a compiled Compact contract.
//
// This harness runs the JavaScript output of the compiler
// (contracts/managed/<name>/contract/index.js) with compact-runtime.
// It does not use a node, an indexer, a proof server or proving keys.
// The output of `yarn compile:fast` (--skip-zk) is sufficient.
//
// Each call() is one transaction. It starts from the current public state,
// the current private state and the coin public key of the caller.
//
// This file is a small version of src/test/sim.ts in midnight-examples.

import {
  type ChargedState,
  type CircuitContext,
  type CircuitResults,
  type ConstructorContext,
  type ConstructorResult,
  type Effects,
  type EncodedZswapLocalState,
  createCircuitContext,
  createConstructorContext,
  sampleContractAddress,
} from '@midnight-ntwrk/midnight-js-protocol/v9/compact-runtime';
import { expect } from 'vitest';

/** The coin public key to use when a test does not set one (hex, 32 bytes). */
export const SIM_COIN_PUBLIC_KEY = '00'.repeat(32);

/** The parts of a compiled `Contract<PS>` that the harness uses. */
export interface SimContract<PS> {
  initialState(context: ConstructorContext<PS>, ...args: never[]): Promise<ConstructorResult<PS>>;
  impureCircuits: object;
}

type ImpureOf<C> = C extends { impureCircuits: infer I } ? I : never;
type CircuitName<C> = keyof ImpureOf<C> & string;
type CircuitFn<C, K extends CircuitName<C>> = ImpureOf<C>[K] extends (...a: infer A) => infer R
  ? (...a: A) => R
  : never;
/** The arguments of a circuit, without the context argument. */
export type CircuitArgs<C, K extends CircuitName<C>> =
  Parameters<CircuitFn<C, K>> extends [unknown, ...infer Rest] ? Rest : never;
/** The value that a circuit returns in Compact. */
export type CircuitResult<C, K extends CircuitName<C>> =
  Awaited<ReturnType<CircuitFn<C, K>>> extends CircuitResults<unknown, infer R> ? R : never;
/** The arguments of the constructor, without the context argument. */
export type ConstructorArgs<C> = C extends { initialState(context: never, ...args: infer A): unknown } ? A : never;

export interface DeployOptions<C, PS, L> {
  /** The compiled contract, for example `new Contract({})`. */
  contract: C;
  /**
   * The compiled `ledger` function. It decodes the public state. The parameter
   * type is `never` so that L comes only from the return type. The generated
   * code imports `ChargedState` from a different module path, and a mismatch
   * there must not make L `unknown`.
   */
  ledger: (state: never) => L;
  privateState: PS;
  /** The constructor arguments, in the order of the declaration. */
  args?: ConstructorArgs<C>;
  /** The hex coin public key of the deployer. Later calls also use it, until as(). */
  coinPublicKey?: string;
}

export class Sim<C extends SimContract<PS>, PS, L> {
  /** The private state that the witnesses of the next call get. */
  privateState: PS;
  private state: ChargedState;
  private caller: string;
  private time: number | undefined;

  private constructor(
    private readonly contract: C,
    private readonly decode: (state: ChargedState) => L,
    readonly address: string,
    state: ChargedState,
    privateState: PS,
    caller: string,
  ) {
    this.state = state;
    this.privateState = privateState;
    this.caller = caller;
  }

  /** Runs the constructor and gives a simulator for the deployed contract. */
  static async deploy<C extends SimContract<PS>, PS, L>(opts: DeployOptions<C, PS, L>): Promise<Sim<C, PS, L>> {
    const caller = opts.coinPublicKey ?? SIM_COIN_PUBLIC_KEY;
    const args = (opts.args ?? []) as never[];
    const result = await opts.contract.initialState(createConstructorContext(opts.privateState, caller), ...args);
    return new Sim(
      opts.contract,
      opts.ledger as (state: ChargedState) => L,
      sampleContractAddress(),
      result.currentContractState.data,
      result.currentPrivateState,
      caller,
    );
  }

  /** Makes later calls come from a different coin public key (hex). */
  as(coinPublicKey: string): this {
    this.caller = coinPublicKey;
    return this;
  }

  /**
   * Sets the block time (seconds since the Unix epoch) for later calls.
   * If you do not set it, the runtime uses the current time.
   */
  at(seconds: number | bigint): this {
    this.time = Number(seconds);
    return this;
  }

  /** The decoded public ledger. */
  ledger(): L {
    return this.decode(this.state);
  }

  /**
   * Runs one circuit as one transaction. If the circuit fails, the public
   * state and the private state do not change.
   */
  async call<K extends CircuitName<C>>(
    circuit: K,
    ...args: CircuitArgs<C, K>
  ): Promise<{ result: CircuitResult<C, K>; ledger: L; effects: Effects; zswap: EncodedZswapLocalState; transcript: unknown[] }> {
    const context: CircuitContext<PS> = createCircuitContext({
      circuitId: circuit,
      contractAddress: this.address,
      coinPublicKeyOrZswapState: this.caller,
      contractState: this.state,
      privateState: this.privateState,
      ...(this.time === undefined ? {} : { time: this.time }),
    });
    const fn = (this.contract.impureCircuits as Record<string, (...a: unknown[]) => Promise<CircuitResults<PS, unknown>>>)[circuit];
    const out = await fn(context, ...args);
    this.state = out.context.callContext.currentQueryContext.state;
    const ps = out.context.callContext.currentPrivateState;
    if (ps !== undefined) this.privateState = ps;
    return {
      result: out.result as CircuitResult<C, K>,
      ledger: this.ledger(),
      effects: out.context.callContext.currentQueryContext.effects,
      // The public transcript (the ledger operations) of the call.
      transcript: ((out.context as { callProofDataTrace?: { publicTranscript: unknown[] }[] }).callProofDataTrace?.at(-1)?.publicTranscript ?? []),
      zswap: out.context.callContext.currentZswapLocalState ?? {
        coinPublicKey: { bytes: new Uint8Array(32) },
        currentIndex: 0n,
        inputs: [],
        outputs: [],
      },
    };
  }
}

/** Makes sure that a circuit call fails. If you give a message, the error must contain it. */
export async function expectRejects(fn: () => Promise<unknown>, message?: string): Promise<void> {
  let error: unknown;
  try {
    await fn();
  } catch (e) {
    error = e;
  }
  expect(error, 'the call did not fail').toBeDefined();
  if (message !== undefined) expect(String((error as Error)?.message ?? error)).toContain(message);
}

/** One unshielded transfer that a call authorizes the contract to make. */
export interface UnshieldedPayment {
  /** The hex address of the user or contract that gets the tokens. */
  to: string;
  amount: bigint;
}

/** The unshielded transfers from the contract in the effects of one call. */
export function unshieldedPayments(effects: Effects): UnshieldedPayment[] {
  return [...effects.claimedUnshieldedSpends].map(([[, address], amount]) => ({
    to: String(address.address),
    amount,
  }));
}

/** The total unshielded amount that one call takes into the contract. */
export function unshieldedReceived(effects: Effects): bigint {
  return [...effects.unshieldedInputs.values()].reduce((a, b) => a + b, 0n);
}

/** The unshielded transfers from the contract in one call, as hex address -> amount. */
export function paidByAddress(effects: Effects): Record<string, bigint> {
  const out: Record<string, bigint> = {};
  for (const { to, amount } of unshieldedPayments(effects)) out[to] = (out[to] ?? 0n) + amount;
  return out;
}

// Shielded effects.
//
// The effects of a call give only hashes: the nullifiers of spent coins, the
// commitments of coins received and sent, and the mint amounts. The Zswap
// local state of the call (`zswap` from call()) gives the coins themselves:
// the inputs (coins that the contract spent) and the outputs (new coins, with
// their recipient). A test reads the amounts and recipients from `zswap`.

const toHex = (u: Uint8Array): string => Buffer.from(u).toString('hex');

/** The shielded mints of one call: hex domain separator -> amount. */
export function shieldedMints(effects: Effects): Record<string, bigint> {
  return Object.fromEntries(effects.shieldedMints);
}

/** One new shielded coin that a call makes. */
export interface ShieldedOutput {
  /** Hex coin public key of the user, or hex address of the contract. */
  to: string;
  /** True if the recipient is a user (a coin public key). */
  toUser: boolean;
  /** Hex token color. */
  color: string;
  value: bigint;
  /** The coin, in circuit argument form. */
  coin: { nonce: Uint8Array; color: Uint8Array; value: bigint };
}

/** The new shielded coins of one call, with their recipients. */
export function shieldedOutputs(zswap: EncodedZswapLocalState): ShieldedOutput[] {
  return zswap.outputs.map(({ coinInfo, recipient }) => ({
    to: toHex(recipient.is_left ? recipient.left.bytes : recipient.right.bytes),
    toUser: recipient.is_left,
    color: toHex(coinInfo.color),
    value: coinInfo.value,
    coin: { nonce: coinInfo.nonce, color: coinInfo.color, value: coinInfo.value },
  }));
}

/**
 * The shielded payouts to users in one call, as hex coin public key -> amount.
 * If you give `color` (hex), only coins of that color count.
 */
export function shieldedPaidByRecipient(zswap: EncodedZswapLocalState, color?: string): Record<string, bigint> {
  const out: Record<string, bigint> = {};
  for (const o of shieldedOutputs(zswap)) {
    if (!o.toUser || (color !== undefined && o.color !== color)) continue;
    out[o.to] = (out[o.to] ?? 0n) + o.value;
  }
  return out;
}

/** The coins that the contract spent in one call (with their mt_index). */
export function shieldedSpent(zswap: EncodedZswapLocalState): EncodedZswapLocalState['inputs'] {
  return zswap.inputs;
}

/** The hashes in the shielded effects of one call, as hex strings. */
export function shieldedHashes(effects: Effects): {
  nullifiers: string[];
  received: string[];
  sent: string[];
} {
  return {
    nullifiers: effects.claimedNullifiers.map(String),
    received: effects.claimedShieldedReceives.map(String),
    sent: effects.claimedShieldedSpends.map(String),
  };
}
