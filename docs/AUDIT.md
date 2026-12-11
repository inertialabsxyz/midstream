# midstream: security audit report

| | |
|---|---|
| Date | 2026-12-10 |
| Commit | `a591deb` (branch `agent-audit`, "add the readme") |
| Re-check | `54bd03a` (after the rebase): LP-01 verified as fixed. The other findings were not re-checked, except by the PoC tests |
| Also reviewed | `docs/private-vault/*`, `docs/MIDNIGHT-LESSONS.md` |
| Toolchain | Compact compiler 0.36.1, ledger v9, midnight-js 5.0.1, wallet SDK 2.0.1 |
| Target | Preprod demo. Severity is given on the **mainnet** scale. The column "Demo blocker" shows what to fix before the demo. |
| Proof of concept | `src/test/audit-poc.sim.test.ts` (in memory). A test passes when the fault is present. |

---

## 1. Summary

midstream has two timed vaults (linear vesting) on Midnight:

- the **NIGHT vault** (`contracts/vaults.compact`), with public data;
- the **private vault** (`contracts/private-vaults.compact`), a note-based
  design for shielded tokens: commitments in a Merkle tree, nullifiers,
  and an encrypted inbox for the delivery of the note.

The cryptographic core of the private vault is good. The Merkle path is bound
to the note, the division witness is checked, zero-value coins are not sent,
and the sealed box is authenticated and has a constant size. The project also
has a strong privacy test with control cases.

The audit found **one Critical** fault, **two High** faults and **three
Medium** faults. The Critical fault (LP-01, F1 in `DESIGN.md`) is **fixed** in
`54bd03a`. The two High faults were not known to the project documents:

1. A party can **lock a vault permanently** for a very small cost, because the
   nullifier is not bound to the note (LP-02). **Fixed** in `52502e3`.
2. The **chain scan accepts a false vault** as a payment to the payee: the
   payout key and the token are not checked (LP-03). **Fixed** in
   `7362117`.

### 1.1 Findings

| ID | Title | Severity | Demo blocker | Status |
|---|---|---|---|---|
| LP-01 | A depositor cancels with an old `now` and takes what is due to the payee (both vaults) | **Critical** | Yes | **Fixed** in `54bd03a`. Verified |
| LP-02 | A party can lock a private vault permanently with a note that has the same `rho` and `salt` | **High** | Yes | **Fixed** in `52502e3`. Verified |
| LP-03 | The scan reports a payee vault that pays a different key, or that holds a worthless token | **High** | Yes | **Fixed** in `7362117`. Verified |
| LP-04 | A payout to the other party cannot be built from the on-chain data: the zswap encryption keys are missing | Medium | Yes | **Fixed** in `a819b0d`. Verified in memory, not on devnet |
| LP-05 | `encryptionKeysFromSeed` accepts a mnemonic and makes a key that anyone can calculate | Medium | Yes, if mnemonics are used | **Fixed** in `42b117c`. Verified |
| LP-06 | Secrets at rest: constant password, new store on each run, NIGHT vault key is not recoverable | Medium | Yes | **Fixed** (not committed yet). Verified in memory |
| LP-07 | The shape of a cancel and of the last claim shows the state of the vault | Low | No | Open |
| LP-08 | The scan can be made slow or can fail: spam, failed transactions, idle timeout | Low | No | Open |
| LP-09 | The scan trusts the indexer for all the data that it checks | Low | No | Open |
| LP-10 | `createVault` can write over an inbox entry | Info | No | Open |
| LP-11 | Note tree capacity and history growth | Info | No | Known (decision 7.4) |
| LP-12 | The remaining 599 s window after the LP-01 fix | Info | No | Accepted |
| LP-13 | The payment address has no network tag | Info | No | Open |
| LP-14 | The X25519 key comes from the raw wallet seed | Info | No | Partly known (threat model 3.3) |
| LP-15 | NIGHT vault: limits of the design | Info | No | Known |
| LP-16 | Build and repository hygiene | Info | No | Open |

### 1.2 Severity scale

| Severity | Meaning (mainnet) |
|---|---|
| Critical | A party or an outsider can take funds that belong to a different party. |
| High | Funds can be locked permanently, or a user can be made to accept a payment that does not exist. Cheap to do. |
| Medium | A required function does not work in production, or a secret can be lost or read, under realistic conditions. |
| Low | A privacy leak, or a denial of service of the DApp, with a limited effect. |
| Info | A design note, a hygiene item or a risk that the project accepts. |

---

## 2. Scope and method

### 2.1 Files

| File | Lines |
|---|---|
| `contracts/vaults.compact` | 164 |
| `contracts/private-vaults.compact` | 222 |
| `contracts/demo-token.compact` | 36 |
| `contracts/witnesses.ts`, `contracts/private-vaults-witnesses.ts` | 84 |
| `contracts/private-vaults-delivery.ts` | 279 |
| `contracts/private-vaults-tracking.ts` | 71 |
| `src/private-vault-scan.ts`, `src/coin-index.ts` | 334 |
| `src/providers.ts`, `src/wallet.ts`, `src/config.ts` | 152 |
| `scripts/*`, `package.json`, `compose.yml` | configuration |

The tests (`src/test/*`) were read as evidence of the intended behaviour. They
are not in scope as product code.

### 2.2 Requirements used

These were given by the project owner or come from the project documents:

- Either party of a private vault can claim or cancel (confirmed by the owner).
  In the NIGHT vault, only the depositor can cancel.
- The payee must never get less than what is released at the time of a cancel
  (the vesting promise), minus the accepted window of `maxNowDelay()`.
- The privacy claims of `docs/private-vault/THREAT-MODEL.md`.
- The payee finds and follows its vaults from the chain only, with no message
  from the depositor.

### 2.3 Method

1. Manual review of each circuit for authorization, arithmetic, time, coin
   handling, state transitions and disclosure.
2. Manual review of the DApp code that makes witnesses, keys, sealed notes and
   scans. In a ZK DApp, this code holds the secrets and decides what the user
   sees as true.
3. A comparison with the Midnight documentation and with
   `docs/MIDNIGHT-LESSONS.md` (time checks, coin rules, `additionalCoinEncPublicKeyMappings`,
   `Opaque` limits).
4. A proof of concept for each finding that can be shown in memory
   (`src/test/audit-poc.sim.test.ts`).
5. After the rebase (`54bd03a`): a re-run of the tests. LP-01 is fixed, and its
   tests are now regression tests.
6. After the LP-02 fix: the AUDIT-02 tests are regression tests.
7. After the merge of `main` (`d578785`) and the LP-03 fix: the AUDIT-03
   tests are regression tests. The `main` branch made `hexToBytes` strict, so
   the AUDIT-04 mnemonic tests are regression tests too. One AUDIT-04 test
   shows the part of LP-05 that remains.
8. After the LP-04 fix: new sim tests and the AUDIT-05 regression tests.
9. After the LP-05 fix: all AUDIT-04 tests are regression tests.
10. After the LP-06 fix: new sim tests and the AUDIT-06 regression tests.

The devnet tests were not run. No finding depends on a real proof.

---

## 3. System overview

### 3.1 NIGHT vault

`createVault` takes NIGHT and stores a public `Vault` record. `claim` can be
called by anyone, and pays only the stored payee address. `cancel` needs the
depositor secret (`depositorKey(id, sk)`), pays the payee what is due, and
refunds the rest.

### 3.2 Private vault

A vault is a note. The contract stores the note commitment in a
`HistoricMerkleTree<24>`, the nullifier of each spent note in a `Set`, and one
sealed copy of the first note in `inbox`. Knowledge of the note opening is the
authorization. A claim spends the note, pays the payee, and inserts the next
note (the change coin, `claimed' = released`, `salt' = nextSalt(rho, salt)`).
A cancel spends the note and pays both parties.

### 3.3 Trust assumptions

| Actor | Trusted for |
|---|---|
| Depositor | Nothing after `createVault`, except what the payee accepts in the note terms |
| Payee | Nothing |
| Outsider | Nothing |
| Proof server | All witnesses (it must be local, threat model 3.3) |
| Indexer | Availability only. See LP-09 for what it can do now |
| Node | Correct block time and correct ledger rules |

---

## 4. Findings

### LP-01. A depositor cancels with an old `now` and takes what is due to the payee

| | |
|---|---|
| Severity | **Critical** |
| Demo blocker | Yes |
| Location | `contracts/private-vaults.compact:143` (`spendNote`), `contracts/vaults.compact:86-88` (`checkNow`) |
| Status | **Fixed** in `54bd03a` (`checkNow` with `maxNowDelay() = 600`). Same as `DESIGN.md` F1. Verified on 2026-12-10 |

**Description.** The caller gives `now`. The circuits check only
`blockTimeGte(now)`, thus that `now` is not after the block time. Nothing
stops a `now` far in the past. A cancel computes `released = releasedAt(now)`,
pays `released - claimed` to the payee, and refunds `total - released` to the
depositor. An old `now` makes the refund larger.

**Attack.** Total 1,000, period 1,000 s, no claim. At 90 % of the period, the
payee is owed 900. The depositor cancels with `now = start`. The payee gets 0
and the depositor gets 1,000. The lowest `now` that passes is the time of the
last claim (an older time makes `released - claimed` negative, and the
circuit fails).

**Evidence.** On `a591deb`, the attack succeeded in both vaults (the
depositor got 1,000 of 1,000).

**Verification of the fix (`54bd03a`).**

- `checkNow` (`contracts/private-vaults.compact:123-126`,
  `contracts/vaults.compact:96-99`) asserts `blockTimeGte(now)` and
  `blockTimeLt(now + 600)`. It is the only time check, and each `claim` and
  `cancel` calls it (private vault: through `spendNote`, line 160; NIGHT
  vault: lines 139 and 159).
- `callTime` (`src/private-vault-scan.ts:190-191`) expects the two time cells
  `now` and `now + 600`, so the note tracking agrees with the new transcript.
- The AUDIT-01 tests are now regression tests. In both vaults, at block
  time `start + 900`: `now = start` and `now = block - 600` are rejected with
  "The time is too old". `now = block - 599` is accepted and pays the payee
  301 and the depositor 699. This is the accepted window (LP-12).
- The 109 project sim tests pass.

**Remaining action.** Deploy only a contract built from `54bd03a` or later.
A contract that was deployed from an older commit cannot be fixed: close the
vaults in it.

### LP-02. A party can lock a private vault permanently

| | |
|---|---|
| Severity | **High** |
| Demo blocker | Yes |
| Location | `contracts/private-vaults.compact:102-104` (`noteNullifier`), `:140-142` (`spendNote`), `:160-170` (`createVault`) |
| Status | **Fixed** in `52502e3`. Verified on 2026-12-10 |

**Description.** The nullifier is `H("private-vault:nullifier", rho, salt)`.
It does not depend on the rest of the note. `createVault` accepts any `rho` and
`salt` from the caller. Thus two different notes can have the same nullifier.
When one of them is spent, the other can never be spent: `claim` and `cancel`
both fail with "The note is already spent". The coin of the second note stays
in the contract for ever. No circuit can move it.

Both parties know `rho` and `salt` of their vault. They can also calculate
the salt of each future note (`nextSalt`).

**Attack (payee).** The payee of vault A claims all that is due now. This
makes note A2 with salt `s2`. The payee then calls `createVault` for a vault
B of 1 unit of any token (for example the demo token, which anyone can mint),
with itself as both parties and with `rho_A` and `s2`. It cancels B at once.
This inserts the nullifier of A2. All of the unreleased funds of A are now
locked. The cost to the payee is two transaction fees and 1 unit of a
worthless token. The depositor loses its refund, and nobody gets the rest of
the vesting.

**Attack (depositor).** The same, at any time. The depositor can use it as a
threat ("accept less, or I lock the vault").

**Evidence.** On `a591deb` and `54bd03a`, the attack locked vault A: `claim`
and `cancel` of A failed with "The note is already spent".

**Verification of the fix.**

- `noteNullifier(c, rho)` = `H("private-vault:nullifier", c, rho)`, with
  `c = noteCommitment(n)` (`contracts/private-vaults.compact:113`).
  `spendNote` uses the `c` that it already calculated for the Merkle path
  check. `nullifierOf` in `contracts/private-vaults-tracking.ts` agrees with
  it.
- The AUDIT-02 tests are now regression tests. The attack on the first note
  and on a later note (after a claim) no longer locks the vault: the payee
  can claim A at the end, and the depositor can cancel A2. On the old
  contract, both tests fail with "The note is already spent".
- A new sim test shows that two notes with the same `rho` and `salt` have
  different nullifiers, and that a change to one field changes the
  nullifier.
- The circuit size does not change: `claim` k=16 (53,127 rows), `cancel`
  k=17 (87,891 rows), the same as before.
- All 120 sim tests pass. The devnet tests and the privacy proof were not run
  again. Run `make test` before the deploy: the proving keys change.

**Remaining action.** The change is not compatible with a contract that is
deployed now. Deploy a new contract. Update the nullifier formula in
`THREAT-MODEL.md` (it is not in this repository).

**Recommendation.** Bind the nullifier to the note commitment, so that each
nullifier has one note only:

```compact
// c = noteCommitment(n). rho is secret, so nf is not linked to the leaf c.
export pure circuit noteNullifier(c: Bytes<32>, rho: Bytes<32>): Bytes<32> {
  return persistentHash<Vector<3, Bytes<32>>>([pad(32, "private-vault:nullifier"), c, rho]);
}
```

A collision then needs a collision of the commitment, which is not
possible. Change `nullifierOf` in `contracts/private-vaults-tracking.ts` and
the privacy test with it. Add a test: two notes with the same `rho` and
`salt` can both be spent. Do not use a `Set` of `rho` values: it shows a
value that both notes have.

### LP-03. The scan reports a payee vault that pays a different key, or that holds a worthless token

| | |
|---|---|
| Severity | **High** |
| Demo blocker | Yes |
| Location | `contracts/private-vaults-delivery.ts:368-389` (`scanInbox`), `src/private-vault-scan.ts:260` (`findVaultsOnChain`) |
| Status | **Fixed** in `7362117`. Verified on 2026-12-11 |

**Description.** `scanInbox` sets `role = 'payee'` when
`note.payee.encKey` is the X25519 key of the party. It does not check
`note.payee.coinKey`, which is the key that gets the payouts. It also does not
check the token color, and it does not check that the terms are what the
payee agreed.

**Attack.** A depositor makes a vault with the payee's `encKey` (public in the
`pvault1` address) and its **own** `coinKey`. The payee's DApp shows "a vault
of 1,000,000 for you, role payee". Each claim pays the depositor. Or: the
depositor makes a correct vault, but with a token that it minted itself (the
demo token, or any token that it controls). In both cases, the payee thinks
that it is paid and delivers its work.

**Evidence.** Up to `d578785`, the scan returned `role: 'payee'` for the
false vault, and a claim by the payee with the found note paid the
depositor's coin key. A vault of any token was also found.

**Verification of the fix.**

- `scanInbox` and `findVaultsOnChain` take a `ScanIdentity`: the X25519 keys,
  the coin public key of the party, and `acceptedColors`. `roleOf`
  (`contracts/private-vaults-delivery.ts:346`) gives a role only when **both**
  keys of that role are the keys of the party. A vault in which the party is
  the payee, of a token that is not in `acceptedColors`, is ignored. The
  depositor role has no token check, because the depositor chose the token.
  An empty `acceptedColors`, or a coin key that is not 32 bytes, makes the
  scan throw. It does not silently accept nothing.
- The callers give the accepted tokens:
  - `ui/` (developer tool): the demo token that the tool was set up with. With
    no demo token, the scan stops with a message.
  - `app/` (midstream): a new Settings section "Accepted tokens", for each
    network. The default comes from `VITE_ACCEPTED_TOKENS`. With an empty
    list, the vault list shows a message that points to Settings.
  - The devnet tests and the privacy test: the wallet coin key and the demo
    token color.
- The AUDIT-03 tests are now regression tests: the false payee vault and the
  vault of an unknown token are ignored. A control vault is found.
- New sim tests ("scan identity checks (LP-03)"): only the X25519 key agrees,
  only the coin key agrees, a false depositor vault, an unknown token (found
  when the party accepts it), a depositor vault of any token, the input
  checks, and a vault in which the party is both payee and depositor.
- All 135 sim tests pass. The type checks of the root, `ui/` and `app/` pass.
  The contract does not change, so there is no new deploy. The devnet tests
  and the two apps were not run.

**Remaining action.** The DApp must still show the terms of a found vault
(total, `start`, `end`, token, other party) before the user trusts it. The
scan cannot know what the parties agreed. The app shows a token only as a
color and a short name (`Token 1a2b3c`). Give the accepted tokens real names
in the app, so that a user can tell them apart.

**Recommendation.**

1. Give `scanInbox` the full identity of the party (coin public key and
   X25519 key). Set `role = 'payee'` only if **both** `payee.coinKey` and
   `payee.encKey` are the keys of the party. Do the same for the depositor.
   Ignore (or show as "not for you") an entry where only one key agrees.
2. Return the token color, the total, `start` and `end` in a form that the UI
   must show. Accept a vault only for a token color on an allowlist that the
   payee sets.
3. Add a sim test for each of the two attacks.

### LP-04. A payout to the other party cannot be built from the on-chain data

| | |
|---|---|
| Severity | Medium |
| Demo blocker | Yes (the "both can cancel" requirement does not work outside the tests) |
| Location | `contracts/private-vaults.compact:51-56` (`Party`), `contracts/private-vaults-delivery.ts` (`PaymentAddress`, `scanInbox:394`, `payoutEncKeyMappings:430`), `app/` and `ui/` `private-vault-api.ts`; `plan.md` fact 18 |
| Status | **Fixed** in two steps: format 0x02 and the long address in `d578785` (branch `main`), then the scan check and the key mapping in `a819b0d`. Verified on 2026-12-11 in memory. Not run on devnet |

**Description.** `sendShielded` to a user needs the **zswap** encryption
public key of the receiver, so that midnight-js can encrypt the coin for the
receiver's wallet. midnight-js finds it only for the caller, or in
`additionalCoinEncPublicKeyMappings`. If the key is not there, midnight-js
throws "Unable to resolve encryption public key" before the proof. This
refusal is on purpose: it stops a coin that the receiver can never find.

The note has the coin public key and the X25519 key of each party, but not
the zswap encryption key. The `pvault1` address has the same two keys.
Thus, from the chain and the address only:

| Call | Payout to | Works? |
|---|---|---|
| Payee claims | Payee (the caller) | Yes |
| Depositor claims for the payee | Payee | **No** |
| Depositor cancels, `due > 0` | Payee | **No** |
| Payee cancels, `refund > 0` | Depositor | **No** |
| Depositor cancels before `start` | Depositor (the caller) | Yes |

The devnet tests pass because they take the keys from the wallet objects of
all parties (`encryptionKeys(payee, depositor, outsider)` in
`src/test/private-vaults.test.ts:177`). A real DApp does not have them.

**Recommendation.**

1. Add the zswap encryption public key of each party to the sealed note
   (it need not be in the commitment) and to the `pvault1` address (a new
   address version).
2. A depositor can put an incorrect key for the payee. Then a cancel pays a
   coin that the payee's wallet does not see. Thus, when `followVault` finds a
   cancel, the payee DApp must calculate the payout coin (the nonce is
   deterministic, `nonce_evolve`) and check that the wallet has it. If the
   wallet does not have it, the DApp must import it or warn the user.
3. Add a devnet test in which each party has only the on-chain data.

**Fix, part 1 (`d578785`, branch `main`).** The sealed note has a new format
0x02 that holds the Zswap encryption keys of both parties. The payment address
has a long form (100 bytes) with the payee's Zswap key. Both apps create only
format 0x02 vaults, refuse the short address, and block a claim or cancel that
needs a key that the note does not have (`missingZswapKey`). This closes
recommendation 1.

**Two faults that remained after part 1:**

- The scan did not check the party's own Zswap key in the note. A depositor
  could give an incorrect key for the payee. A cancel by the depositor then
  paid the payee a coin that the payee's wallet does not see
  (recommendation 2).
- **New:** `encMappings` in both apps put the caller's own wallet key in the
  map first, and then the keys from the note. The key from the note replaced
  the caller's own key for the same coin key. The session coin key and
  `bytesToHex` both give lower-case hex, so this happened in normal use. Thus
  an incorrect payee key in the note probably also changed the key for the
  payee's **own** claims. Each payout of the payee would then go to a coin that
  its wallet does not see. This depends on midnight-js using the mapping for
  the caller's own key. That was not tested.

**Fix, part 2 (`a819b0d`).**

- `ScanIdentity.zswapEncKey` (optional). When a party gives it, the scan
  accepts only a format 0x02 note that gives this key for each role of the
  party (`ownZswapKeyAgrees`). Both apps give the wallet's Zswap key. The
  Node.js tests do not give it, so their format 0x01 vaults still work. A
  party cannot check the key of the other party. That is the other party's
  own risk, and the other party's scan checks it.
- `payoutEncKeyMappings` (`contracts/private-vaults-delivery.ts`) builds the
  mappings for both apps. It puts the caller's own wallet key last, so a key
  from the note never replaces it.
- With part 2, the check in recommendation 2 (calculate the payout coin after a
  cancel) is not necessary: a vault with an incorrect key for the party is not
  shown, so the party does not trust it.

**Verification.**

- New sim tests ("Zswap keys for the payouts (LP-04)", 10 tests): each party
  finds a correct 0x02 vault; the payee ignores an incorrect payee key; the
  payee does not check the depositor's key (the depositor does); a 0x01 vault
  is ignored when the party gives its key; a party that is both payee and
  depositor needs its key in both places; the input checks; and the mapping
  (own key wins, keys from the note, no keys).
- AUDIT-05 (2 regression tests): the attack with an incorrect payee key fails
  in the scan and in the mapping.
- All 147 sim tests pass. The type checks of the root, `ui/` and `app/` pass.

**Remaining action.** Recommendation 3 is still open: run a claim and a
cancel by each party on devnet, with the keys from the sealed note only (not
from the wallet objects). Until then, the cross-party payout is verified only
in memory. The sim does not check a coin ciphertext.

### LP-05. `encryptionKeysFromSeed` accepts a mnemonic and makes a key that anyone can calculate

| | |
|---|---|
| Severity | Medium (High if a mnemonic wallet is used) |
| Demo blocker | Yes, if the demo uses `MIDNIGHT_PREPROD_MNEMONIC` |
| Location | `contracts/private-vaults-delivery.ts:92` (`hexToBytes`), `:121` (`encryptionKeysFromSeed`) |
| Status | **Fixed** in two steps: the strict `hexToBytes` in `d578785` (branch `main`), then the seed size check in `42b117c`. Verified on 2026-12-11 |

**Description.** A string seed goes through `Buffer.from(hex, 'hex')`. This
function does not fail on a character that is not hex. It stops at the first
such character. A mnemonic gives an empty seed (or 1 byte if the first word
starts with two hex letters, for example "abandon"). HKDF then gives a secret
key that anyone can calculate. With that key, anyone can open all notes of
the user: the amounts, the times, both parties and `rho`/`salt`. With the
opening, anyone can also cancel the vault.

The project supports mnemonics (`WalletSecret` in `src/wallet.ts:18`,
`.env.preprod.example`). The tests use only hex seeds, so they do not find
this.

**Evidence.** Up to `52502e3`, two different mnemonics gave the same key,
which is the key of an empty seed.

**Status after `d578785`.** `hexToBytes` now throws for a text that is not
hex, or that has an odd length. Thus a mnemonic is refused ("Not a hex
string"). The two AUDIT-04 mnemonic tests are now regression tests.

After `d578785`, a short seed was still accepted: the text `'ab'` gave a
1-byte seed, and an empty `Uint8Array` gave the key of an empty seed. Anyone
can calculate both keys.

**Fix, part 2 (`42b117c`).** `encryptionKeysFromSeed` throws for a
seed with less than `MIN_SEED_SIZE` (32) bytes, as bytes or as hex text. A
longer seed, for example a 64-byte BIP-39 seed, is accepted. For a text that
is not hex, the error tells the user to give the BIP-39 seed bytes, not the
mnemonic words. All callers give 32 bytes (the test wallet seeds are SHA-256
hex digests), so no caller changes. The browser apps do not use this function
(they make a random key).

**Verification.**

- The AUDIT-04 tests are regression tests: a mnemonic, a mnemonic that starts
  with hex letters, a 1-byte hex seed and an empty seed are refused.
- New sim tests: seeds of 0, 1, 16 and 31 bytes are refused as bytes and as
  hex; a 64-byte seed is accepted, and its hex form gives the same keys; a
  `0x` prefix is accepted; a mnemonic gives the BIP-39 message.
- All 150 sim tests pass. The type checks of the root, `ui/` and `app/` pass.

**Note.** The function cannot find a seed that is long but weak (for example
32 zero bytes). The seed of a real wallet is random. Do not use the public
test seeds of `src/test/wallets.ts` on a network with value.

**Recommendation.** Accept only a `Uint8Array` of 32 bytes or more (or 64 hex
characters, checked with `/^[0-9a-f]{64,}$/i`). Throw for anything else. For a
mnemonic wallet, derive from the BIP-39 seed bytes, not from the words. Do the
same in `hexToBytes` of `decodePaymentAddress` (a non-hex address now gives a
length error, which is safe, but the check must be explicit).

### LP-06. Secrets at rest: constant password, new store on each run, NIGHT vault key is not recoverable

| | |
|---|---|
| Severity | Medium |
| Demo blocker | Yes |
| Location | `src/providers.ts` (`buildProviders`, `ephemeralStore`), `contracts/witnesses.ts:32` (`vaultsSecretKeyFrom`), `ui/src/midnight/night-vault-api.ts`, `ui/src/components/NightVaultPanel.tsx` |
| Status | **Fixed** in two steps: the browser store in `d578785` (branch `main`), then the Node.js store and the NIGHT key after `42b117c` (not committed yet). Verified on 2026-12-11 in memory |

**Description.**

- The private state store has the constant password `'Vaults-Test-Password'`.
  The store holds the note opening (the authorization for a private vault)
  and the NIGHT vault depositor secret. Anyone who gets the files can read
  them.
- The store name is `vaults-${Date.now()}`. Each run of the DApp opens a new,
  empty store.
- The NIGHT vault depositor secret is 32 random bytes
  (`createVaultsPrivateState`). It is not derived from the wallet seed. When
  the store is lost (for example at the next run), the depositor can never
  cancel that vault. The private vault can recover its notes from the inbox,
  but the NIGHT vault has no recovery.

**Recommendation.** Before the demo, take the password from the user (or from
a key that the wallet derives). Use a fixed store name for each account.
Derive the NIGHT vault secret from the wallet seed with HKDF and a domain
label, as done for the X25519 key. Mark `src/providers.ts` as test code if it
is not for the demo.

**Fix, part 1 (`d578785`, branch `main`).** The browser apps (`ui/`, `app/`)
have their own store: a fixed database name for each wallet account, a
passphrase that the user types (checked for strength, kept in memory only),
and a canary entry that finds an incorrect passphrase at unlock. This closes
the first two items for the browser. But the NIGHT vault key in `ui/` was
still random, and the recovery key file did not have it.

**Fix, part 2 (not committed yet).**

- `vaultsSecretKeyFrom(root)` (`contracts/witnesses.ts`) derives the
  depositor key with HKDF-SHA256 and its own label
  (`night-vault:depositor:v1`). The root must have 32 bytes or more: the
  wallet seed in Node.js, or the note key in the browser.
  `createVaultsPrivateState` has no random default key now: the caller must
  give the key.
- `ui/`: the NIGHT vault key comes from the note key, so the recovery key file
  recovers both. The NIGHT tab asks for the note key first. A store with a
  random key from an older version keeps that key (it is the only key that
  cancels the old vaults), and the tab shows a warning that the recovery key
  does not recover it (`depositorKeyIsRecoverable`). `app/` has no NIGHT
  vault.
- `src/providers.ts`: `buildProviders` requires the store name and password
  (`PrivateStore`). There is no constant password in the code. The devnet
  tests use `ephemeralStore()`: a new store with a strong random password,
  checked with the `validatePassword` rule of midnight-js. The devnet NIGHT
  test gives a random key with a "test only" comment, because its wallet can
  come from a mnemonic (no seed bytes).

**Verification.**

- New sim tests ("depositor key and private store (LP-06)", 5 tests): the key
  is the same for the same root and different for a different root; it is not
  the root and not the note key of the same root; a short root and a key that
  is not 32 bytes are refused; after the store is lost, a random key cannot
  cancel and the key from the root can; `ephemeralStore` gives a new name and
  a strong password each time.
- AUDIT-06 (2 regression tests).
- All 157 sim tests pass. The type checks of the root, `ui/` and `app/` pass.
  `yarn.lock` does not change (`midnight-js-utils` 5.0.1 was in it already).
  The devnet tests and the browser tool were not run.

**Note.** With the note key, a person can now also cancel the NIGHT vaults of
the user. A cancel pays the payee and the refund address in the vault, so it
cannot take funds. The same person can already cancel the private vaults
(the note opening is the authorization).

### LP-07. The shape of a cancel and of the last claim shows the state of the vault

| | |
|---|---|
| Severity | Low |
| Location | `contracts/private-vaults.compact:188-198`, `:211-221` |

**Description.** The number of shielded outputs and the ledger operations of a
call are public.

- A cancel with one payout to the caller side and no change shows `due == 0`
  (before `start`, or no new release since the last claim). A cancel with two
  payouts shows a cancel in the period. A cancel with one payout after `end`
  shows `refund == 0`.
- The last claim has no change output and no `notes.insert`. It shows that
  a vault is complete.

With a small anonymity set, this helps to link calls to one vault (threat
model 3.1). `MIDNIGHT-LESSONS.md` section 4 knows the general rule, but the
threat model does not list these two leaks.

**Recommendation.** Add the two items to the threat model section 2. If
needed, make each call have the same shape: always one change coin (keep 1
unit of the total in the vault until the last call, because a zero-value
coin is not sent), and always one `notes.insert` (insert a dummy commitment
in the last claim).

### LP-08. The scan can be made slow or can fail

| | |
|---|---|
| Severity | Low |
| Location | `src/private-vault-scan.ts:72-112`, `:214`, `:256`; `contracts/private-vaults-delivery.ts:259` |

**Description.**

- `createVault` is open to anyone, with any token and any `ct` up to about
  32 KB. Each scan downloads all calls of the contract from height 0, and
  does one X25519 and two AEAD operations for each inbox entry. An attacker
  can add many 1-unit vaults of a self-minted token. The cost is only the
  fees. The scan time grows linearly.
- `followVault` takes the **first** claim or cancel whose transcript has the
  nullifier. It does not check the result status of the transaction. If a
  failed transaction with the same nullifier is in the list (possible with
  `FailFallible`), the scan reads the wrong `now` and throws.
- The subscription stops after 3 s with no message. A slow indexer gives an
  incomplete list (`DESIGN.md` F3). The scan then throws. It does not give a
  wrong vault.

**Recommendation.** Keep a local cache of scanned calls and continue from the
last height. Skip inbox entries with a size other than `SEALED_SIZE` before
the X25519 operation (this is done in `openNote`, keep it). Filter calls by
`transactionResult.status == SUCCESS`. Use the block height of the state
read as the end of the subscription, not a timer.

### LP-09. The scan trusts the indexer for all the data that it checks

| | |
|---|---|
| Severity | Low |
| Location | `src/private-vault-scan.ts:247-252` |

**Description.** The ledger state (`notes`, `nullifiers`, `inbox`) and the
calls come from the same indexer. A malicious indexer cannot make a false
note (it does not know `rho` and `salt`). But it can hide a vault, show a
vault as closed, or give an incorrect `zswapStartIndex` (the claim then fails).
This is denial of service and false status, not loss of funds.

**Recommendation.** Document it in the threat model. For a high-value user,
check the contract state root against a node that the user trusts.

### LP-10. `createVault` can write over an inbox entry

| | |
|---|---|
| Severity | Info |
| Location | `contracts/private-vaults.compact:169` |

`Map.insert` replaces a value. A second `createVault` with the same note
(only a party knows it, and it must pay the coin again) replaces the sealed
note. The effect is small (only a party can do it), but
`assert(!inbox.member(c), …)` makes the rule explicit. Note that this adds a
ledger read, which can add conflicts (lessons 3.3). LP-02 is fixed, so a
second note with related data can no longer lock a vault.

### LP-11. Note tree capacity and history growth

| | |
|---|---|
| Severity | Info |
| Location | `contracts/private-vaults.compact:73` |

Each vault uses one leaf, and one more for each claim. At 2^24 leaves, each
`notes.insert` fails: no new vault, and no claim except the last claim of a
vault. A cancel still works (it does not insert). The history of roots grows
by about 100 bytes for each insert (decision 7.4). This is acceptable for the
demo. Plan a migration path for mainnet (a new contract, or a prune circuit
with a time limit).

### LP-12. The remaining 599 s window after the LP-01 fix

| | |
|---|---|
| Severity | Info (accepted) |

After the fix, a depositor can still cancel with a `now` up to 599 s old, and
keep `total × 599 / (end − start)` that is due to the payee. For a short
vault (for example a period of 1 hour), this is up to 16 % of the total. Make
sure that the product sets a minimum period, or reduce `maxNowDelay()` to
the measured worst time from the proof to the block.

### LP-13. The payment address has no network tag

| | |
|---|---|
| Severity | Info |
| Location | `contracts/private-vaults-delivery.ts:93-115` |

`pvault1` + hex has no network identifier. An address made on Preprod is
accepted on Mainnet. Add the network id to the address (and to the checksum),
in the same way as the Midnight Bech32m addresses do.

### LP-14. The X25519 key comes from the raw wallet seed

| | |
|---|---|
| Severity | Info |
| Location | `contracts/private-vaults-delivery.ts:84-88` |

The DApp needs the wallet seed. A browser wallet (for example Lace) does not
give its seed to a DApp. Thus the current design requires the user to paste
a seed into the DApp, which is a large key-handling risk. There is also no
forward secrecy (known, threat model 3.3). For a product, derive the note key
from a value that the wallet API can give, or keep a separate key that the
user backs up.

### LP-15. NIGHT vault: limits of the design

| | |
|---|---|
| Severity | Info (known) |
| Location | `contracts/vaults.compact` |

- The payee cannot cancel, and the payee address cannot change. If the payee
  loses its address, the released funds go to that address.
- Anyone can call `claim`. A third party can make many small claims, which
  gives the payee many small UTXOs. The third party pays the fees.
- All vault data is public. The depositor address is public through the
  unshielded inputs that pay `createVault`, although `depositorKey` hides the
  link between vaults in the contract state.
- `plan.md` fact 19: contract NIGHT transfers do not work on Mainnet now.
- The arithmetic is correct: `releasedAt` cannot overflow (`total × elapsed`
  is below 2^128), the quotient is checked, and `claimed` keeps the released
  amount, so the rounding does not accumulate.

### LP-16. Build and repository hygiene

| | |
|---|---|
| Severity | Info |

- `package.json` has two `"resolutions"` keys. JSON keeps only the last one
  (`effect`). The first one (`@midnight-ntwrk/wallet-sdk: 1.2.0`) has no
  effect. Also, `@midnight-ntwrk/wallet-sdk` in `dependencies` is a different
  scope from the installed `@midnightntwrk/wallet-sdk`. Merge the two keys and
  remove the line that is not used.
- `pragma language_version >= 0.23` has no upper limit. Pin the range that
  was tested (`>= 0.28 && < 0.29`, or the form that the compiler accepts).
- The README refers to `docs/private-vault/THREAT-MODEL.md`, which is not
  committed in `54bd03a` (`DESIGN.md` and `MIDNIGHT-LESSONS.md` are). Commit
  the threat model, or remove the reference.
- `demo-token.compact` lets anyone mint (known, and correct for a test). Do
  not deploy it in an environment where a user can think that it has value
  (see LP-03).

---

## 5. What is done well

- `spendNote` binds the Merkle path to the note (`path.leaf == c`). Without
  this, any valid path passes.
- The division witness is checked (`r < d` and `q·d + r == n`).
- Commitment, nullifier and next salt use different domain labels.
- No zero-value coin is sent. `claim` requires `released > claimed`.
- `coin.value == total` and `claimed == 0` at creation. The invariant
  `coin.value == total − claimed` then holds by construction.
- The sealed box: constant size, AEAD bound to the contract address, the body
  authenticates both key wraps, low-order keys are rejected, the trailing byte
  rule for `Opaque` is applied.
- The scan opens the commitment and checks that it is in the tree before it
  uses a note. It fails with an error and does not give a wrong state.
- The change-nonce calculation is compared with the circuit in the tests, so
  a compiler change is found.
- The privacy test searches all public data, with a control test.
- `compose.yml` binds all services to `127.0.0.1`.

---

## 6. Recommendations in order

Before the Preprod demo:

1. Deploy only a contract built from `54bd03a` or later (LP-01, fixed).
2. Bind the nullifier to the commitment (LP-02, fixed).
3. Check both keys of the role and the token color in the scan (LP-03, fixed).
4. Put the zswap encryption keys in the note and the address, and test the
   cross-party payouts with on-chain data only (LP-04, fixed; the devnet test
   is still open).
5. Reject a non-hex or short seed in `encryptionKeysFromSeed` (LP-05, fixed).
6. Fix the private state store and derive the NIGHT vault secret from the
   seed (LP-06, fixed).

Before Mainnet: all the items above, then LP-07 to LP-16, a full devnet run,
a second review of the changed circuits, and a review of the final DApp (the
user interface and the wallet connection were not in this scope).

---

## Appendix A. Proof-of-concept tests

File: `src/test/audit-poc.sim.test.ts`. Run:

```sh
make compile-fast
npx vitest run src/test/audit-poc.sim.test.ts
```

For a fixed finding, a test passes when the attack fails. All findings with a
test (LP-01 to LP-06) are fixed, so all tests are regression tests.

| Test | Finding | Before the fix | Now |
|---|---|---|---|
| AUDIT-01 private vault: attack with `now = start` is rejected | LP-01 | Fail (attack worked) | Pass (fixed) |
| AUDIT-01 private vault: `block - 600` rejected, `block - 599` pays 301 / 699 | LP-01 | Fail | Pass |
| AUDIT-01 NIGHT vault: attack with `now = start` is rejected | LP-01 | Fail (attack worked) | Pass (fixed) |
| AUDIT-01 NIGHT vault: `block - 600` rejected, `block - 599` pays 301 / 699 | LP-01 | Fail | Pass |
| AUDIT-02 a 1-unit vault B with A's `rho`/`salt` does not lock A | LP-02 | Fail (vault locked) | Pass (fixed in `52502e3`) |
| AUDIT-02 the same attack on a later note does not lock it | LP-02 | Fail (vault locked) | Pass (fixed in `52502e3`) |
| AUDIT-03 a vault that pays the depositor is not found as a payee vault | LP-03 | Fail (found as payee) | Pass (fixed in `7362117`) |
| AUDIT-03 a vault of a token that the payee does not accept is not found | LP-03 | Fail (found) | Pass (fixed in `7362117`) |
| AUDIT-03 control: the correct vault is found | LP-03 | Pass | Pass |
| AUDIT-04 a mnemonic is refused | LP-05 | Fail (same key for all) | Pass (fixed in `d578785`) |
| AUDIT-04 a mnemonic that starts with hex letters is refused | LP-05 | Fail (1-byte seed) | Pass (fixed in `d578785`) |
| AUDIT-04 a short seed (1 byte, or empty) is refused | LP-05 | Fail (accepted) | Pass (fixed in `42b117c`) |
| AUDIT-06 a depositor that lost its store cancels with the key from its root | LP-06 | Fail (random key lost) | Pass (fixed, not committed) |
| AUDIT-06 `createVaultsPrivateState` has no random default key | LP-06 | Fail (random default) | Pass (fixed, not committed) |
| AUDIT-05 the payee scan ignores an incorrect payee Zswap key | LP-04 | No check (vault shown) | Pass (fixed in `a819b0d`) |
| AUDIT-05 the payee's own payout key comes from its wallet | LP-04 | Note key replaced it | Pass (fixed in `a819b0d`) |

When a fault is fixed, change its test to expect the correct behaviour, and
keep it as a regression test.
