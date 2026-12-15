// In-memory tests for the demo shielded token and the Phase 1 test helpers.
//
//   make test-sim
//
// The devnet suite (demo-token.test.ts) mints and transfers with real proofs.

import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { coinCommitment } from '@midnight-ntwrk/midnight-js-protocol/v9';
import { decodeShieldedCoinInfo } from '@midnight-ntwrk/midnight-js-protocol/v9/compact-runtime';
import {
  Contract,
  DEMO_TOKEN_DOMAIN,
  DemoTokenContract,
  createVaultsPrivateState,
  demoTokenLedger,
  ledger,
  witnesses,
} from '../../contracts';
import { domainSeparator, freshCoin, mintNonce, simCoin, tokenColor } from './coins.js';
import { assertNotInPublicState, collectPublicBytes, findInPublicState } from './privacy.js';
import { Sim, shieldedHashes, shieldedMints, shieldedOutputs, shieldedPaidByRecipient } from './sim.js';

const bytes32 = () => new Uint8Array(randomBytes(32));
const hex = (u: Uint8Array) => Buffer.from(u).toString('hex');

const deployToken = () => Sim.deploy({ contract: new DemoTokenContract({}), ledger: demoTokenLedger, privateState: {} });

describe('demo token (in memory)', () => {
  it('mints a coin to the recipient, and the call effects show the minted coin', async () => {
    const sim = await deployToken();
    const recipient = { bytes: bytes32() };
    const nonce = mintNonce();
    const amount = 5_000n;

    const out = await sim.call('mint', recipient, amount, nonce);

    // The mint effect: the amount, keyed by the domain separator.
    expect(shieldedMints(out.effects)).toEqual({ [hex(domainSeparator(DEMO_TOKEN_DOMAIN))]: amount });
    expect(out.ledger.mintCount).toBe(1n);

    // The minted coin: one output to the recipient, with the nonce of the call
    // and the color of this contract.
    const color = tokenColor(DEMO_TOKEN_DOMAIN, sim.address);
    const outputs = shieldedOutputs(out.zswap);
    expect(outputs).toHaveLength(1);
    expect(outputs[0]).toMatchObject({ to: hex(recipient.bytes), toUser: true, color: color.hex, value: amount });
    expect(outputs[0]!.coin.nonce).toEqual(nonce);
    expect(shieldedPaidByRecipient(out.zswap, color.hex)).toEqual({ [hex(recipient.bytes)]: amount });

    // The effects have the commitment of that coin as a coin sent, and nothing
    // else that is shielded.
    const expected = coinCommitment(decodeShieldedCoinInfo(outputs[0]!.coin), hex(recipient.bytes));
    expect(shieldedHashes(out.effects)).toEqual({ nullifiers: [], received: [], sent: [expected] });
  });

  it('gives the same color for each mint, and counts the mints', async () => {
    const sim = await deployToken();
    const a = await sim.call('mint', { bytes: bytes32() }, 1n, mintNonce());
    const b = await sim.call('mint', { bytes: bytes32() }, 2n, mintNonce());
    expect(shieldedOutputs(a.zswap)[0]!.color).toBe(shieldedOutputs(b.zswap)[0]!.color);
    expect(b.ledger.mintCount).toBe(2n);
  });

  it('does not put the recipient or the nonce in public state', async () => {
    const sim = await deployToken();
    const recipient = { bytes: bytes32() };
    const nonce = mintNonce();
    const out = await sim.call('mint', recipient, 7n, nonce);
    assertNotInPublicState(out.ledger, { recipient: recipient.bytes, nonce });
  });
});

describe('coin helpers', () => {
  it('freshCoin makes a coin of the color and value, with a new random nonce each time', () => {
    const color = tokenColor(DEMO_TOKEN_DOMAIN, 'ab'.repeat(32));
    const a = freshCoin(color, 10n);
    const b = freshCoin(color, 10n);
    expect(a.color).toEqual(color.bytes);
    expect(a.value).toBe(10n);
    expect(a.nonce).toHaveLength(32);
    expect(a.nonce).not.toEqual(b.nonce);
  });

  it('simCoin keeps a nonce that the test gives', () => {
    const nonce = bytes32();
    const color = bytes32();
    expect(simCoin(3n, color, nonce)).toEqual({ nonce, color, value: 3n });
  });
});

describe('privacy helpers', () => {
  // The NIGHT vault puts the payee address in public state on purpose. This is
  // the control: the helper must find it.
  const deployVaults = () =>
    Sim.deploy({ contract: new Contract(witnesses), ledger, privateState: createVaultsPrivateState(bytes32()) });

  it('finds a value that is in public state on purpose (control)', async () => {
    const sim = await deployVaults();
    const payee = { bytes: bytes32() };
    const refund = { bytes: bytes32() };
    const out = await sim.at(1_800_000_000n).call('createVault', payee, refund, 1_000_000n, 1_800_000_100n, 1_800_001_100n);

    expect(findInPublicState(out.ledger, payee.bytes)).toBe('vaults[0].value.payee.bytes');
    expect(() => assertNotInPublicState(out.ledger, { payee: payee.bytes })).toThrow(/payee found in public state/);
  });

  it('finds a value that is a part of a larger public byte string', () => {
    const secret = bytes32();
    const field = new Uint8Array([1, 2, ...secret, 3]);
    expect(findInPublicState({ data: field }, secret)).toBe('data');
  });

  it('does not find a value that is not in public state', async () => {
    const sim = await deployVaults();
    const out = await sim.at(1_800_000_000n).call('createVault', { bytes: bytes32() }, { bytes: bytes32() }, 1_000_000n, 1_800_000_100n, 1_800_001_100n);

    expect(collectPublicBytes(out.ledger).length).toBeGreaterThan(0);
    expect(findInPublicState(out.ledger, bytes32())).toBeNull();
    expect(() => assertNotInPublicState(out.ledger, { other: bytes32() })).not.toThrow();
  });
});
