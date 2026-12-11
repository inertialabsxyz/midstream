// In-memory tests for the encrypted delivery of a vault note (Phase 5).
//
//   make test-sim
//
// Unit tests of contracts/private-vaults-delivery.ts, and inbox scans on the
// compiled contract (sim harness).

import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  type Note,
  NOTE_SIZE,
  PrivateVaultsContract,
  SEALED_SIZE,
  SEALED_SIZE_NAMED,
  VAULT_NAME_MAX,
  checkVaultName,
  createPrivateVaultsPrivateState,
  decodeNote,
  decodePaymentAddress,
  encodeNote,
  encodePaymentAddress,
  encryptionKeysFromSeed,
  encryptionKeysFromSecret,
  openNote,
  openSealed,
  payoutEncKeyMappings,
  randomEncryptionKeys,
  privateVaultsLedger,
  privateVaultsPureCircuits,
  privateVaultsWitnesses,
  scanInbox,
  sealNote,
} from '../../contracts';
import { simCoin } from './coins.js';
import { Sim, shieldedPaidByRecipient } from './sim.js';

const bytes32 = () => new Uint8Array(randomBytes(32));
const hex = (u: Uint8Array) => Buffer.from(u).toString('hex');
const ADDRESS = hex(bytes32());

// Each party: a wallet seed gives its X25519 keys. The coin key is random here.
const payeeKeys = encryptionKeysFromSeed(bytes32());
const depositorKeys = encryptionKeysFromSeed(bytes32());
const outsiderKeys = encryptionKeysFromSeed(bytes32());
const PAYEE = { coinKey: { bytes: bytes32() }, encKey: payeeKeys.publicKey };
const DEPOSITOR = { coinKey: { bytes: bytes32() }, encKey: depositorKeys.publicKey };
const COLOR = bytes32();

// What each party scans with: its X25519 keys, its coin key, and the token it accepts as a payee.
const PAYEE_ID = { keys: payeeKeys, coinKey: PAYEE.coinKey.bytes, acceptedColors: [COLOR] };
const DEPOSITOR_ID = { keys: depositorKeys, coinKey: DEPOSITOR.coinKey.bytes, acceptedColors: [COLOR] };
const OUTSIDER_ID = { keys: outsiderKeys, coinKey: bytes32(), acceptedColors: [COLOR] };

const T0 = 1_800_000_000n;
const START = T0 + 100n;
const END = START + 1000n;

const newNote = (total = 1000n, payee = PAYEE): Note => ({
  coin: simCoin(total, COLOR),
  total,
  claimed: 0n,
  start: START,
  end: END,
  payee,
  depositor: DEPOSITOR,
  rho: bytes32(),
  salt: bytes32(),
});

describe('delivery (unit)', () => {
  describe('private payment address', () => {
    it('encodes and decodes the coin key and the encryption key', () => {
      const text = encodePaymentAddress({ coinKey: PAYEE.coinKey.bytes, encKey: PAYEE.encKey });
      expect(text.startsWith('pvault1')).toBe(true);
      const back = decodePaymentAddress(text);
      expect(back.coinKey).toEqual(PAYEE.coinKey.bytes);
      expect(back.encKey).toEqual(PAYEE.encKey);
    });

    it('rejects a changed character (checksum)', () => {
      const text = encodePaymentAddress({ coinKey: PAYEE.coinKey.bytes, encKey: PAYEE.encKey });
      const i = 'pvault1'.length + 10;
      const changed = text.slice(0, i) + (text[i] === '0' ? '1' : '0') + text.slice(i + 1);
      expect(() => decodePaymentAddress(changed)).toThrow('Incorrect checksum');
    });

    it('rejects a low-order encryption key', () => {
      const text = encodePaymentAddress({ coinKey: PAYEE.coinKey.bytes, encKey: new Uint8Array(32) });
      expect(() => decodePaymentAddress(text)).toThrow('not a usable X25519 key');
    });

    it('encodes and decodes the long form with the Zswap encryption key', () => {
      const zswapEncKey = bytes32();
      const text = encodePaymentAddress({ coinKey: PAYEE.coinKey.bytes, encKey: PAYEE.encKey, zswapEncKey });
      expect(text.length).toBe('pvault1'.length + 200);
      expect(decodePaymentAddress(text)).toEqual({ coinKey: PAYEE.coinKey.bytes, encKey: PAYEE.encKey, zswapEncKey });
      const i = 'pvault1'.length + 150;
      const changed = text.slice(0, i) + (text[i] === '0' ? '1' : '0') + text.slice(i + 1);
      expect(() => decodePaymentAddress(changed)).toThrow('Incorrect checksum');
    });

    it('rejects an address of a different length or with non-hex characters', () => {
      const text = encodePaymentAddress({ coinKey: PAYEE.coinKey.bytes, encKey: PAYEE.encKey });
      expect(() => decodePaymentAddress(text.slice(0, -2))).toThrow('68 or 100 bytes');
      expect(() => decodePaymentAddress(text.slice(0, -1) + 'z')).toThrow('hex');
    });

    it('a random key pair and its backup give the same keys', () => {
      const k = randomEncryptionKeys();
      expect(encryptionKeysFromSecret(k.secretKey)).toEqual(k);
      expect(randomEncryptionKeys().secretKey).not.toEqual(k.secretKey);
    });

    it('gives the same encryption keys for the same seed', () => {
      const seed = bytes32();
      expect(encryptionKeysFromSeed(seed)).toEqual(encryptionKeysFromSeed(seed));
      expect(encryptionKeysFromSeed(hex(seed))).toEqual(encryptionKeysFromSeed(seed));
      expect(encryptionKeysFromSeed('0x' + hex(seed))).toEqual(encryptionKeysFromSeed(seed));
    });

    // docs/AUDIT.md, LP-05.
    it('refuses a seed with less than 32 bytes, as bytes or as hex', () => {
      for (const n of [0, 1, 16, 31]) {
        expect(() => encryptionKeysFromSeed(new Uint8Array(n))).toThrow('32 bytes or more');
        expect(() => encryptionKeysFromSeed('ab'.repeat(n))).toThrow('32 bytes or more');
      }
    });

    it('accepts a seed of 32 bytes or more (for example a 64-byte BIP-39 seed)', () => {
      const long = new Uint8Array(randomBytes(64));
      expect(encryptionKeysFromSeed(long).secretKey).toHaveLength(32);
      expect(encryptionKeysFromSeed(hex(long))).toEqual(encryptionKeysFromSeed(long));
    });

    it('refuses a mnemonic and other text that is not hex, with a useful message', () => {
      expect(() => encryptionKeysFromSeed('zoo zone zero youth young you yellow year yard wrong write wrist')).toThrow('BIP-39 seed bytes');
      expect(() => encryptionKeysFromSeed('abc')).toThrow('not hex');
    });
  });

  describe('note encoding', () => {
    it('encodes all fields in NOTE_SIZE bytes and decodes them', () => {
      const n = { ...newNote(2n ** 64n - 1n), claimed: 5n };
      const b = encodeNote(n);
      expect(b.length).toBe(NOTE_SIZE);
      expect(decodeNote(b)).toEqual(n);
    });
  });

  describe('sealed note', () => {
    it('decrypts with the payee key and with the depositor key', () => {
      const n = newNote();
      const blob = sealNote(n, ADDRESS);
      expect(openNote(blob, payeeKeys.secretKey, ADDRESS)).toEqual(n);
      expect(openNote(blob, depositorKeys.secretKey, ADDRESS)).toEqual(n);
    });

    it('format 0x02: gives the Zswap keys of both parties to each recipient', () => {
      const n = newNote();
      const zswapKeys = { payee: bytes32(), depositor: bytes32() };
      const blob = sealNote(n, ADDRESS, zswapKeys);
      expect(blob.length).toBe(SEALED_SIZE);
      expect(openSealed(blob, payeeKeys.secretKey, ADDRESS)).toEqual({ note: n, zswapKeys });
      expect(openSealed(blob, depositorKeys.secretKey, ADDRESS)).toEqual({ note: n, zswapKeys });
      expect(openNote(blob, payeeKeys.secretKey, ADDRESS)).toEqual(n);
      expect(openSealed(blob, outsiderKeys.secretKey, ADDRESS)).toBeUndefined();
      // Format 0x01 has no Zswap keys.
      expect(openSealed(sealNote(n, ADDRESS), payeeKeys.secretKey, ADDRESS)).toEqual({ note: n });
    });

    it('format 0x02: does not decrypt when any one byte is changed', () => {
      const blob = sealNote(newNote(), ADDRESS, { payee: bytes32(), depositor: bytes32() });
      for (let i = 0; i < blob.length; i++) {
        const changed = blob.slice();
        changed[i] ^= 0x01;
        expect(openSealed(changed, payeeKeys.secretKey, ADDRESS), `byte ${i}`).toBeUndefined();
      }
    });

    it('format 0x03: gives the Zswap keys and the vault name to each recipient', () => {
      const n = newNote();
      const zswapKeys = { payee: bytes32(), depositor: bytes32() };
      for (const name of ['Rent, March', '', 'Café für Zoë 🎉', 'x'.repeat(VAULT_NAME_MAX)]) {
        const blob = sealNote(n, ADDRESS, zswapKeys, name);
        expect(blob.length).toBe(SEALED_SIZE_NAMED);
        expect(blob[blob.length - 1]).toBe(1);
        expect(openSealed(blob, payeeKeys.secretKey, ADDRESS)).toEqual({ note: n, zswapKeys, name });
        expect(openSealed(blob, depositorKeys.secretKey, ADDRESS)).toEqual({ note: n, zswapKeys, name });
        expect(openSealed(blob, outsiderKeys.secretKey, ADDRESS)).toBeUndefined();
      }
      expect(SEALED_SIZE_NAMED).toBe(SEALED_SIZE + 64);
    });

    it('format 0x03: does not decrypt when any one byte is changed', () => {
      const blob = sealNote(newNote(), ADDRESS, { payee: bytes32(), depositor: bytes32() }, 'Rent');
      for (let i = 0; i < blob.length; i++) {
        const changed = blob.slice();
        changed[i] ^= 0x01;
        expect(openSealed(changed, payeeKeys.secretKey, ADDRESS), `byte ${i}`).toBeUndefined();
      }
    });

    it('format 0x03: the size does not show the name', () => {
      const zswapKeys = { payee: bytes32(), depositor: bytes32() };
      const sizes = new Set(['', 'a', 'Rent, March', 'x'.repeat(VAULT_NAME_MAX)].map((x) => sealNote(newNote(), ADDRESS, zswapKeys, x).length));
      expect([...sizes]).toEqual([SEALED_SIZE_NAMED]);
      const blob = hex(sealNote(newNote(), ADDRESS, zswapKeys, 'Rent, March'));
      expect(blob.includes(Buffer.from('Rent, March').toString('hex'))).toBe(false);
    });

    it('a vault name must be short, in its normal form, and without control characters', () => {
      const zswapKeys = { payee: bytes32(), depositor: bytes32() };
      expect(checkVaultName('  Rent  ')).toBe('Rent');
      expect(checkVaultName('Cafe\u0301')).toBe('Caf\u00e9');
      // 64 bytes: 1 too many. 21 three-byte characters are 63 bytes: permitted.
      expect(() => checkVaultName('x'.repeat(VAULT_NAME_MAX + 1))).toThrow(/maximum/);
      expect(checkVaultName('€'.repeat(21))).toBe('€'.repeat(21));
      expect(() => checkVaultName('€'.repeat(22))).toThrow(/maximum/);
      for (const bad of ['a\nb', 'a\u0000b', 'pay\u202Eetner', 'a\u2066b']) expect(() => checkVaultName(bad)).toThrow(/control/);
      // sealNote refuses a name that checkVaultName would change, and a name without the Zswap keys.
      expect(() => sealNote(newNote(), ADDRESS, zswapKeys, ' Rent')).toThrow(/normal form/);
      expect(() => sealNote(newNote(), ADDRESS, undefined, 'Rent')).toThrow(/Zswap/);
    });

    it('does not decrypt with a different key', () => {
      const blob = sealNote(newNote(), ADDRESS);
      expect(openNote(blob, outsiderKeys.secretKey, ADDRESS)).toBeUndefined();
    });

    it('does not decrypt for a different contract address', () => {
      const blob = sealNote(newNote(), ADDRESS);
      expect(openNote(blob, payeeKeys.secretKey, hex(bytes32()))).toBeUndefined();
    });

    it('does not decrypt when any one byte is changed', () => {
      const blob = sealNote(newNote(), ADDRESS);
      for (let i = 0; i < blob.length; i++) {
        const changed = blob.slice();
        changed[i] ^= 0x01;
        expect(openNote(changed, payeeKeys.secretKey, ADDRESS), `byte ${i}`).toBeUndefined();
      }
    });

    it('does not decrypt a blob of a different size or random bytes', () => {
      const blob = sealNote(newNote(), ADDRESS);
      expect(openNote(blob.subarray(0, blob.length - 1), payeeKeys.secretKey, ADDRESS)).toBeUndefined();
      expect(openNote(new Uint8Array([...blob, 1]), payeeKeys.secretKey, ADDRESS)).toBeUndefined();
      expect(openNote(new Uint8Array(randomBytes(SEALED_SIZE)), payeeKeys.secretKey, ADDRESS)).toBeUndefined();
    });

    it('has the same size for different note values, and does not end in a zero byte', () => {
      const sizes = new Set<number>();
      for (const total of [1n, 1000n, 123_456_789n, 2n ** 64n - 1n]) {
        for (let i = 0; i < 25; i++) {
          const blob = sealNote({ ...newNote(total), start: BigInt(i), end: 2n ** 64n - 1n }, ADDRESS);
          sizes.add(blob.length);
          expect(blob[blob.length - 1]).toBe(1);
        }
      }
      expect([...sizes]).toEqual([SEALED_SIZE]);
      expect(SEALED_SIZE).toBe(603);
    });

    it('does not show the note fields or the recipient keys', () => {
      const n = newNote();
      const blob = hex(sealNote(n, ADDRESS));
      for (const v of [n.coin.nonce, n.rho, n.salt, PAYEE.coinKey.bytes, PAYEE.encKey, DEPOSITOR.encKey]) {
        expect(blob.includes(hex(v))).toBe(false);
      }
    });
  });
});

// The contract and the scan.
const deploy = () =>
  Sim.deploy({
    contract: new PrivateVaultsContract(privateVaultsWitnesses),
    ledger: privateVaultsLedger,
    privateState: createPrivateVaultsPrivateState(),
  });
type VaultSim = Awaited<ReturnType<typeof deploy>>;

const create = (sim: VaultSim, note: Note, ct = sealNote(note, sim.address)) => sim.at(T0).call('createVault', note, ct);

describe('delivery (contract and scan)', () => {
  it('createVault writes the sealed note in the inbox, with the commitment as the key', async () => {
    const sim = await deploy();
    const n = newNote();
    const ct = sealNote(n, sim.address);
    const out = await create(sim, n, ct);
    const c = privateVaultsPureCircuits.noteCommitment(n);
    expect(out.ledger.inbox.size()).toBe(1n);
    expect(out.ledger.inbox.lookup(c)).toEqual(ct);
  });

  it('the payee finds the vault from the ledger only, and claims with it', async () => {
    const sim = await deploy();
    const n = newNote();
    const { ledger } = await create(sim, n);
    const found = scanInbox(ledger, PAYEE_ID, sim.address);
    expect(found).toHaveLength(1);
    expect(found[0]!.role).toBe('payee');
    expect(found[0]!.note).toEqual(n);
    // The payee claims with the note that it found.
    sim.privateState = createPrivateVaultsPrivateState(found[0]!.note, 7n);
    const out = await sim.as(hex(PAYEE.coinKey.bytes)).at(START + 250n).call('claim', START + 250n);
    expect(shieldedPaidByRecipient(out.zswap)).toEqual({ [hex(PAYEE.coinKey.bytes)]: 250n });
  });

  it('the scan gives the Zswap keys of a format 0x02 note', async () => {
    const sim = await deploy();
    const n = newNote();
    const zswapKeys = { payee: bytes32(), depositor: bytes32() };
    const { ledger } = await create(sim, n, sealNote(n, sim.address, zswapKeys));
    expect(scanInbox(ledger, PAYEE_ID, sim.address)).toEqual([
      { commitment: privateVaultsPureCircuits.noteCommitment(n), note: n, role: 'payee', zswapKeys },
    ]);
  });

  it('the scan gives the vault name of a format 0x03 note, and still finds the older formats', async () => {
    const sim = await deploy();
    const zswapKeys = { payee: bytes32(), depositor: bytes32() };
    const named = newNote(100n);
    const older = newNote(200n);
    await create(sim, named, sealNote(named, sim.address, zswapKeys, 'Rent, March'));
    const { ledger } = await create(sim, older, sealNote(older, sim.address, zswapKeys));
    const found = scanInbox(ledger, PAYEE_ID, sim.address);
    const byTotal = [...found].sort((x, y) => Number(x.note.total - y.note.total));
    expect(byTotal.map((f) => [f.note.total, f.name])).toEqual([
      [100n, 'Rent, March'],
      [200n, undefined],
    ]);
    expect(byTotal[1]).not.toHaveProperty('name');
  });

  it('an outsider finds nothing', async () => {
    const sim = await deploy();
    const { ledger } = await create(sim, newNote());
    expect(scanInbox(ledger, OUTSIDER_ID, sim.address)).toEqual([]);
  });

  it('ignores a vault with garbage, a short blob, or the blob of a different note, and does not fail', async () => {
    const sim = await deploy();
    const good = newNote();
    await create(sim, good);
    const garbage = new Uint8Array(randomBytes(SEALED_SIZE));
    garbage[SEALED_SIZE - 1] = 1;
    await create(sim, newNote(), garbage);
    await create(sim, newNote(), Uint8Array.of(1, 2, 3));
    // A valid blob, but for a different note than the commitment of its key.
    const { ledger } = await create(sim, newNote(), sealNote(newNote(), sim.address));
    expect(ledger.inbox.size()).toBe(4n);
    const found = scanInbox(ledger, PAYEE_ID, sim.address);
    expect(found.map((f) => f.note)).toEqual([good]);
  });

  it('the depositor recovers all its vaults with only its keys (no private state)', async () => {
    const sim = await deploy();
    const otherPayee = { coinKey: { bytes: bytes32() }, encKey: outsiderKeys.publicKey };
    const notes = [newNote(100n), newNote(200n, otherPayee), newNote(300n), newNote(400n, otherPayee)];
    let ledger = sim.ledger();
    for (const n of notes) ledger = (await create(sim, n)).ledger;
    sim.privateState = createPrivateVaultsPrivateState();
    const found = scanInbox(ledger, DEPOSITOR_ID, sim.address);
    expect(found.every((f) => f.role === 'depositor')).toBe(true);
    expect(found.map((f) => f.note.total).sort()).toEqual([100n, 200n, 300n, 400n]);
    // The payee of two of them finds only those two.
    expect(scanInbox(ledger, PAYEE_ID, sim.address).map((f) => f.note.total).sort()).toEqual([100n, 300n]);
  });
});

// docs/AUDIT.md, LP-03: a role needs both keys of the party, and a payee vault
// must hold a token that the party accepts.
describe('scan identity checks (LP-03)', () => {
  it('ignores a vault with the payee X25519 key and a different payout coin key', async () => {
    const sim = await deploy();
    const spoof = { ...newNote(), payee: { coinKey: DEPOSITOR.coinKey, encKey: PAYEE.encKey } };
    const { ledger } = await create(sim, spoof);
    expect(scanInbox(ledger, PAYEE_ID, sim.address)).toEqual([]);
  });

  it('ignores a vault with the payee coin key and a different X25519 key', async () => {
    const sim = await deploy();
    // The payee can read it (it is sealed to the depositor key, which is the payee's), but no role has both payee keys.
    const odd = {
      ...newNote(),
      payee: { coinKey: PAYEE.coinKey, encKey: outsiderKeys.publicKey },
      depositor: { coinKey: DEPOSITOR.coinKey, encKey: PAYEE.encKey },
    };
    const { ledger } = await create(sim, odd);
    expect(scanInbox(ledger, PAYEE_ID, sim.address)).toEqual([]);
  });

  it('ignores a vault that names the depositor X25519 key with a different refund coin key', async () => {
    const sim = await deploy();
    const spoof = { ...newNote(), depositor: { coinKey: { bytes: bytes32() }, encKey: DEPOSITOR.encKey } };
    const { ledger } = await create(sim, spoof);
    expect(scanInbox(ledger, DEPOSITOR_ID, sim.address)).toEqual([]);
    // The payee keys are correct, so the payee still finds it.
    expect(scanInbox(ledger, PAYEE_ID, sim.address)).toHaveLength(1);
  });

  it('ignores a payee vault of a token that the payee does not accept, and finds it when the payee accepts it', async () => {
    const sim = await deploy();
    const other = bytes32();
    const n = { ...newNote(), coin: simCoin(1000n, other) };
    const { ledger } = await create(sim, n);
    expect(scanInbox(ledger, PAYEE_ID, sim.address)).toEqual([]);
    expect(scanInbox(ledger, { ...PAYEE_ID, acceptedColors: [COLOR, other] }, sim.address).map((f) => f.note)).toEqual([n]);
  });

  it('finds a depositor vault of any token: the depositor chose it', async () => {
    const sim = await deploy();
    const n = { ...newNote(), coin: simCoin(1000n, bytes32()) };
    const { ledger } = await create(sim, n);
    expect(scanInbox(ledger, DEPOSITOR_ID, sim.address).map((f) => [f.role, f.note])).toEqual([['depositor', n]]);
  });

  it('refuses an empty list of accepted colors and a coin key that is not 32 bytes', async () => {
    const sim = await deploy();
    const { ledger } = await create(sim, newNote());
    expect(() => scanInbox(ledger, { ...PAYEE_ID, acceptedColors: [] }, sim.address)).toThrow('acceptedColors is empty');
    expect(() => scanInbox(ledger, { ...PAYEE_ID, coinKey: new Uint8Array(31) }, sim.address)).toThrow('32 bytes');
  });

  it('finds a vault in which the party is both payee and depositor, as payee', async () => {
    const sim = await deploy();
    const self = { ...newNote(), depositor: PAYEE };
    const { ledger } = await create(sim, self);
    expect(scanInbox(ledger, PAYEE_ID, sim.address).map((f) => f.role)).toEqual(['payee']);
  });
});

// docs/AUDIT.md, LP-04: the Zswap encryption keys of the parties, for a payout
// to the party that is not the caller.
describe('Zswap keys for the payouts (LP-04)', () => {
  const PAYEE_ZSWAP = bytes32();
  const DEPOSITOR_ZSWAP = bytes32();
  const PAYEE_Z = { ...PAYEE_ID, zswapEncKey: PAYEE_ZSWAP };
  const DEPOSITOR_Z = { ...DEPOSITOR_ID, zswapEncKey: DEPOSITOR_ZSWAP };
  const createWith = (sim: VaultSim, n: Note, zswapKeys?: { payee: Uint8Array; depositor: Uint8Array }) =>
    create(sim, n, sealNote(n, sim.address, zswapKeys));

  it('with its Zswap key, each party finds a format 0x02 vault that gives that key', async () => {
    const sim = await deploy();
    const n = newNote();
    const { ledger } = await createWith(sim, n, { payee: PAYEE_ZSWAP, depositor: DEPOSITOR_ZSWAP });
    expect(scanInbox(ledger, PAYEE_Z, sim.address).map((f) => f.role)).toEqual(['payee']);
    expect(scanInbox(ledger, DEPOSITOR_Z, sim.address).map((f) => f.role)).toEqual(['depositor']);
  });

  it('the payee ignores a vault that gives an incorrect Zswap key for the payee', async () => {
    const sim = await deploy();
    const { ledger } = await createWith(sim, newNote(), { payee: bytes32(), depositor: DEPOSITOR_ZSWAP });
    expect(scanInbox(ledger, PAYEE_Z, sim.address)).toEqual([]);
    // Without a Zswap key in the identity (Node.js tests), the scan does not check it.
    expect(scanInbox(ledger, PAYEE_ID, sim.address)).toHaveLength(1);
  });

  it('the payee does not check the Zswap key of the depositor (only the depositor can)', async () => {
    const sim = await deploy();
    const { ledger } = await createWith(sim, newNote(), { payee: PAYEE_ZSWAP, depositor: bytes32() });
    expect(scanInbox(ledger, PAYEE_Z, sim.address)).toHaveLength(1);
    expect(scanInbox(ledger, DEPOSITOR_Z, sim.address)).toEqual([]);
  });

  it('with its Zswap key, a party ignores a format 0x01 vault (no Zswap keys)', async () => {
    const sim = await deploy();
    const { ledger } = await createWith(sim, newNote());
    expect(scanInbox(ledger, PAYEE_Z, sim.address)).toEqual([]);
  });

  it('a party that is payee and depositor needs its key in both places', async () => {
    const sim = await deploy();
    const self = { ...newNote(), depositor: PAYEE };
    const { ledger: l1 } = await createWith(sim, self, { payee: PAYEE_ZSWAP, depositor: bytes32() });
    expect(scanInbox(l1, PAYEE_Z, sim.address)).toEqual([]);
    const self2 = { ...newNote(), depositor: PAYEE };
    const { ledger: l2 } = await createWith(sim, self2, { payee: PAYEE_ZSWAP, depositor: PAYEE_ZSWAP });
    expect(scanInbox(l2, PAYEE_Z, sim.address).map((f) => f.note)).toEqual([self2]);
  });

  it('refuses a Zswap key that is not 32 bytes', async () => {
    const sim = await deploy();
    const { ledger } = await createWith(sim, newNote());
    expect(() => scanInbox(ledger, { ...PAYEE_ID, zswapEncKey: new Uint8Array(31) }, sim.address)).toThrow('32 bytes');
  });

  describe('payoutEncKeyMappings', () => {
    const n = newNote();

    it('maps each party coin key to its Zswap key from the note', () => {
      const m = payoutEncKeyMappings(n, { payee: PAYEE_ZSWAP, depositor: DEPOSITOR_ZSWAP }, { coinKey: PAYEE.coinKey.bytes, zswapEncKey: PAYEE_ZSWAP });
      expect(m).toEqual(
        new Map([
          [hex(PAYEE.coinKey.bytes), hex(PAYEE_ZSWAP)],
          [hex(DEPOSITOR.coinKey.bytes), hex(DEPOSITOR_ZSWAP)],
        ]),
      );
    });

    it('uses the caller wallet key, not the note key, for the caller coin key', () => {
      const wrong = bytes32();
      const m = payoutEncKeyMappings(n, { payee: wrong, depositor: DEPOSITOR_ZSWAP }, { coinKey: PAYEE.coinKey.bytes, zswapEncKey: PAYEE_ZSWAP });
      expect(m.get(hex(PAYEE.coinKey.bytes))).toBe(hex(PAYEE_ZSWAP));
    });

    it('without Zswap keys in the note, maps only the caller', () => {
      const m = payoutEncKeyMappings(n, undefined, { coinKey: DEPOSITOR.coinKey.bytes, zswapEncKey: DEPOSITOR_ZSWAP });
      expect(m).toEqual(new Map([[hex(DEPOSITOR.coinKey.bytes), hex(DEPOSITOR_ZSWAP)]]));
    });

    it('refuses an own key that is not 32 bytes', () => {
      expect(() => payoutEncKeyMappings(n, undefined, { coinKey: new Uint8Array(31), zswapEncKey: PAYEE_ZSWAP })).toThrow('32 bytes');
    });
  });
});
