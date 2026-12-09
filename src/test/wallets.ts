// Fixed wallets for the private vault devnet tests (local network only).
//
// The genesis wallet (Alice, seed 00…01) holds the NIGHT on the local network.
// The other three seeds are SHA-256 hashes of a fixed label. They are public
// test values. Do not use them on a network with real value.

import { createHash } from 'node:crypto';

export const ALICE_SEED = '0000000000000000000000000000000000000000000000000000000000000001';

const seedFor = (label: string): string =>
  createHash('sha256').update(`linear-pay/private-vault/${label}`).digest('hex');

export const TEST_WALLETS = {
  depositor: seedFor('depositor'),
  payee: seedFor('payee'),
  outsider: seedFor('outsider'),
} as const;

export type TestWalletName = keyof typeof TEST_WALLETS;
