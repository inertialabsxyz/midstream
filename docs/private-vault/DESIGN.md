# midstream: system design

This document describes the committed code of midstream. Use it to verify the
design. Each process has a diagram. Each rule has a reference to the code, in
the form `file:line`.

The diagrams use Mermaid. GitHub, VS Code (with a Mermaid extension) and the
JetBrains Markdown viewer show them.

Two types of diagram show the system as swimlanes:

- A **sequence diagram**: each vertical line is one lane (one actor).
- A **flowchart with lanes**: each box with a title is one lane. A step is in the
  lane of the actor that does it.

Section 15 is a checklist for the verification. Section 16 gives the findings
from the preparation of this document, and what was done for each. Finding
F1 was a design fault. It is fixed (section 16).

## Contents

1. [System overview](#1-system-overview)
2. [Components and files](#2-components-and-files)
3. [Data model of the private vault](#3-data-model-of-the-private-vault)
4. [Ledger state and what is public](#4-ledger-state-and-what-is-public)
5. [Life of a vault](#5-life-of-a-vault)
6. [Process: create a vault](#6-process-create-a-vault)
7. [Process: deliver the note (inbox)](#7-process-deliver-the-note-inbox)
8. [Process: claim](#8-process-claim)
9. [Process: cancel](#9-process-cancel)
10. [Process: find and follow a vault from the chain](#10-process-find-and-follow-a-vault-from-the-chain)
11. [Process: concurrent calls and the retry](#11-process-concurrent-calls-and-the-retry)
12. [The NIGHT vault](#12-the-night-vault)
13. [The demo token](#13-the-demo-token)
14. [Build and test process](#14-build-and-test-process)
15. [Verification checklist](#15-verification-checklist)
16. [Findings for the review](#16-findings-for-the-review)

---

## 1. System overview

midstream has two timed vaults on Midnight. A depositor locks tokens for a
payee. The amount that the payee can get increases linearly from a start time
to an end time.

| Contract | Token | Who sees the vault data |
|---|---|---|
| `contracts/vaults.compact` (NIGHT vault) | NIGHT (unshielded) | All users: the amounts, the times and the addresses are public |
| `contracts/private-vaults.compact` (private vault) | Any shielded token | Only the depositor and the payee |

The rest of this document is about the private vault, except section 12.

```mermaid
flowchart LR
  subgraph PartyD["Lane: Depositor device"]
    DD["DApp code<br/>(contracts/*.ts, src/*.ts)"]
    DW["Wallet<br/>(seed, coins, DUST)"]
    DPS["Private state store<br/>(note, coinIndex)"]
  end
  subgraph PartyP["Lane: Payee device"]
    PD["DApp code"]
    PW["Wallet"]
    PPS["Private state store"]
  end
  subgraph Services["Lane: Services"]
    PS["Proof server<br/>(gets the witnesses)"]
    IX["Indexer<br/>(GraphQL, HTTP and WebSocket)"]
  end
  subgraph Chain["Lane: Midnight chain"]
    N["Node"]
    L["Contract ledger<br/>notes, nullifiers, inbox"]
    Z["Zswap commitment tree<br/>(the coins)"]
  end
  DD --> DW
  DD --> DPS
  PD --> PW
  PD --> PPS
  DD -- "prove call" --> PS
  PD -- "prove call" --> PS
  DW -- "submit transaction" --> N
  PW -- "submit transaction" --> N
  N --> L
  N --> Z
  IX -- "reads" --> N
  DD -- "contract state, calls" --> IX
  PD -- "contract state, calls" --> IX
```

Main design decisions:

| Decision | Value | Where |
|---|---|---|
| Token | Any shielded token (decision 7.1 a) | `createVault` takes any `ShieldedCoinInfo` |
| Authorization | Knowledge of the note opening | `spendNote`, `contracts/private-vaults.compact:158` |
| Who can cancel | The depositor and the payee, with one cancel circuit (decision 7.2 a) | `cancel`, `contracts/private-vaults.compact:229` |
| Time of a call | The caller gives `now`. It must be in the 600 s before the block time (`maxNowDelay`) | `checkNow`, `contracts/private-vaults.compact:132` |
| Note tree depth | 24 (decision 7.3) | `contracts/private-vaults.compact:75`, `:87`, `:165` |
| History of the tree | Never reset (decision 7.4 a) | No `resetHistory` call |
| Delivery to the payee | Sealed note in the contract `inbox` | `contracts/private-vaults-delivery.ts` |
| Next note after a claim | Calculated from public data, no message | `contracts/private-vaults-tracking.ts` |
| Concurrent calls | Retry one time from the new state (decision for Phase 3) | `src/test/private-vaults.test.ts:205` |

---

## 2. Components and files

| File | Lane | What it does |
|---|---|---|
| `contracts/private-vaults.compact` | Chain (circuits) | The ledger state and the circuits `createVault`, `claim`, `cancel` |
| `contracts/private-vaults-witnesses.ts` | Caller device | The witnesses: `noteOpening`, `coinIndex`, `notePath`, `divide` |
| `contracts/private-vaults-delivery.ts` | Caller device | X25519 keys from the seed, payment address `pvault1…`, note encoding, sealed box, inbox scan |
| `contracts/private-vaults-tracking.ts` | Caller device | The next note after a claim: `changeNonce`, `releasedAt`, `noteAfterClaim`, `nullifierOf` |
| `src/private-vault-scan.ts` | Caller device and indexer | Reads all calls of the contract, finds the vaults of a party, follows each vault to its current note |
| `src/coin-index.ts` | Caller device | The Zswap tree index (`mt_index`) of a vault coin, from one transaction (no network call) |
| `contracts/index.ts` | Caller device | Exports the compiled contracts and the helpers |
| `src/wallet.ts`, `src/providers.ts`, `src/config.ts` | Caller device | Wallet, midnight-js providers, network addresses |
| `contracts/demo-token.compact` | Chain | A shielded test token. Any user can mint it |
| `contracts/vaults.compact`, `contracts/witnesses.ts` | Chain and caller device | The NIGHT vault (section 12) |
| `scripts/fund-wallets.ts`, `scripts/wait-for-dust.ts` | Test setup | Fund the test wallets on the local network |
| `src/test/*.test.ts` | Test | In-memory tests (`*.sim.test.ts`) and devnet tests |

---

## 3. Data model of the private vault

A vault is a sequence of **notes**. Each claim spends one note and makes the
next note. The ledger stores only a commitment to each note.

```mermaid
classDiagram
  class Note {
    coin: ShieldedCoinInfo
    total: Uint64
    claimed: Uint64
    start: Uint64
    end: Uint64
    payee: Party
    depositor: Party
    rho: Bytes32
    salt: Bytes32
  }
  class Party {
    coinKey: ZswapCoinPublicKey
    encKey: Bytes32 X25519 key
  }
  class ShieldedCoinInfo {
    nonce: Bytes32
    color: Bytes32
    value: Uint128
  }
  class PrivateState {
    note: Note or undefined
    coinIndex: bigint
  }
  class Ledger {
    notes: HistoricMerkleTree depth 24
    nullifiers: Set of Bytes32
    inbox: Map of Bytes32 to 603- or 667-byte blob
  }
  Note --> Party : payee, depositor
  Note --> ShieldedCoinInfo : coin
  PrivateState --> Note
  Ledger ..> Note : stores only commitments
```

Source: `contracts/private-vaults.compact:53-81`,
`contracts/private-vaults-witnesses.ts:14-19`.

### 3.1 Rules of a note

| Rule | Where it is enforced |
|---|---|
| `coin.value == total - claimed` | `createVault` checks `coin.value == total` and `claimed == 0` (`:189-190`). `claim` makes the next coin from the change of the payout, so the rule stays true |
| `total > 0` | `createVault`, `:187` |
| `end > start` | `createVault`, `:188` |
| `rho` is random, from the depositor | DApp: `random32()`, `contracts/private-vaults-witnesses.ts:51`. The circuit does not check it |
| The first `salt` is random | DApp: `random32()`. The circuit does not check it |
| The next `salt` is `nextSalt(rho, salt)` | `claim`, `:221` |

### 3.2 Hash functions

| Value | Formula | Code |
|---|---|---|
| Note commitment | `persistentCommit([pad(32,"private-vault:note"), coin, total, claimed, start, end, payee, depositor, rho], salt)` | `noteCommitment`, `:95` |
| Nullifier | `persistentHash([pad(32,"private-vault:nullifier"), c, rho])`, with `c = noteCommitment(n)` | `noteNullifier`, `:113` |
| Next salt | `persistentHash([pad(32,"private-vault:salt"), rho, salt])` | `nextSalt`, `:118` |
| Change coin nonce | `upgradeFromTransient(transientHash([field("midnight:kernel:nonce_evolve/2"), degradeToTransient(nonce)]))` | Made by the compiler for `sendShielded`. Copied in `changeNonce`, `contracts/private-vaults-tracking.ts:39` |

The commitment and the nullifier use different domains. Each note has a new
salt. Thus each note has a different commitment and a different nullifier.

The nullifier is bound to the commitment, thus to all fields of the note. Two
different notes always have different nullifiers, also if a caller gives them
the same `rho` and `salt`. Before this rule, the nullifier was
`H(rho, salt)`, and a party could make a second note with the `rho` and `salt`
of a vault, spend it, and lock the vault for ever (`docs/AUDIT.md`, LP-02).

`c` is public (a leaf of `notes`), but `rho` is secret to the two parties.
Thus a nullifier does not show which commitment it spends.

### 3.3 The released amount

```
releasedAt(n, t) = 0                                     if t <= start
                 = total                                 if t >= end
                 = floor(total * (t - start) / (end - start))   otherwise
```

The circuit gets the quotient from the `divide` witness and checks it:
`r < duration` and `q * duration + r == numerator`
(`contracts/private-vaults.compact:139-153`). The DApp uses the same formula in
`releasedAt`, `contracts/private-vaults-tracking.ts:48`.

### 3.4 The time of a call

A circuit cannot read the block time. It can only compare the block time with
a value. Thus the caller gives `now`, and `checkNow`
(`contracts/private-vaults.compact:132`) makes two checks:

| Check | Error | Stops |
|---|---|---|
| `blockTimeGte(now)`: `now` is not after the block time | "The time is in the future" | A claim or a cancel that uses a future time to release more |
| `blockTimeLt(now + maxNowDelay())`: `now` is less than 600 s before the block time | "The time is too old" | A cancel by the depositor that uses an old time to take back an amount that is due to the payee (finding F1) |

```mermaid
flowchart LR
  subgraph Time["Lane: checkNow (block time B)"]
    A["now <= B - 600<br/>Fail: The time is too old"]
    OK["B - 600 < now <= B<br/>Accepted"]
    C["now > B<br/>Fail: The time is in the future"]
    A --- OK --- C
  end
```

The DApp uses `now = clock - 30 s`. A proof takes 10 to 25 s, and a retry
waits 15 s and proves again with the same `now`. Thus 600 s gives a large
margin. A transaction that waits more than 600 s for a block fails, and the
caller must make it again with a new `now`.

The window has a cost: the depositor can still move a cancel back by up to
599 s. The most that the payee can lose is the amount released in 599 s:
`total × 599 / (end - start)`. For a vault of one year, this is less than
0.002 % of the total.

The NIGHT vault has the same `checkNow` (`contracts/vaults.compact:96`).

---

## 4. Ledger state and what is public

| Ledger field | Type | Written by | Contents |
|---|---|---|---|
| `notes` | `HistoricMerkleTree<24, Bytes<32>>` | `createVault`, `claim` | One leaf for each note commitment. All past roots stay valid |
| `nullifiers` | `Set<Bytes<32>>` | `claim`, `cancel` (in `spendNote`) | One nullifier for each spent note |
| `inbox` | `Map<Bytes<32>, Opaque<"Uint8Array">>` | `createVault` | Key: the first note commitment of a vault. Value: the sealed note (603 bytes, or 667 bytes with a vault name) |

What each call shows in public, and what it keeps private:

| Call | Public | Private |
|---|---|---|
| `createVault` | The commitment, the sealed note, the time of the call, a Zswap output to the contract | The coin (nonce, value), total, times, both parties, `rho`, `salt` |
| `claim` | The nullifier, `now` and `now + 600`, the next commitment (if the vault is not complete), a Zswap spend and outputs | Which note is spent, the amounts, the payee key, the change coin |
| `cancel` | The nullifier, `now` and `now + 600`, a Zswap spend and outputs | Which note is spent, the amounts, both keys |

The token color is possibly public (see `THREAT-MODEL.md`, section 2).

---

## 5. Life of a vault

```mermaid
stateDiagram-v2
  [*] --> Open : createVault (note 0, claimed = 0)
  Open --> Open : claim, released less than total<br/>(spend note k, insert note k+1)
  Open --> Complete : claim, released == total<br/>(spend note k, no new note)
  Open --> Cancelled : cancel by depositor or payee<br/>(spend note k)
  Complete --> [*]
  Cancelled --> [*]
```

`followVault` gives the same three states: `open`, `complete`, `cancelled`
(`src/private-vault-scan.ts:198-202`).

When a note is spent, its nullifier is in `nullifiers`. A second spend of the
same note fails with "The note is already spent" (`:167`).

---

## 6. Process: create a vault

### 6.1 Swimlane flowchart

```mermaid
flowchart TB
  subgraph Payee["Lane: Payee"]
    P1["Give the payment address pvault1… to the depositor<br/>(coinKey + X25519 encKey + checksum)"]
  end
  subgraph Depositor["Lane: Depositor DApp"]
    D1["decodePaymentAddress: check prefix, length, checksum, usable key"]
    D2["Make the note: coin = freshCoin(color, total),<br/>claimed = 0, start, end, payee, depositor,<br/>rho = random32(), salt = random32()"]
    D3["sealNote(note, contract address, zswapKeys, name) → 667-byte blob<br/>(603 bytes without a name)"]
    D4["Call createVault(note, blob)"]
  end
  subgraph Wallet["Lane: Depositor wallet"]
    W1["Balance the transaction:<br/>pay the fresh coin from own coins, make change,<br/>pay the fee in DUST"]
  end
  subgraph Prover["Lane: Proof server"]
    PR1["Prove the createVault circuit"]
  end
  subgraph Chain["Lane: Node and contract"]
    C1{"total > 0, end > start,<br/>claimed == 0, coin.value == total?"}
    C2["receiveShielded(note.coin)"]
    C3["notes.insert(commitment)"]
    C4["inbox.insert(commitment, blob)"]
    C5["Reject the transaction"]
  end
  P1 --> D1 --> D2 --> D3 --> D4 --> W1 --> PR1 --> C1
  C1 -- yes --> C2 --> C3 --> C4
  C1 -- no --> C5
```

Source: `createVault`, `contracts/private-vaults.compact:186-196`.

### 6.2 Sequence

```mermaid
sequenceDiagram
  autonumber
  actor P as Payee
  participant D as Depositor DApp
  participant W as Depositor wallet
  participant PS as Proof server
  participant N as Node
  participant C as Contract ledger
  P->>D: payment address pvault1…
  D->>D: make note (fresh coin, random rho, random salt)
  D->>D: sealNote(note, contract) for payee and depositor
  D->>W: createVault(note, blob)
  W->>W: balance (spend own coins, change, DUST fee)
  W->>PS: prove
  PS-->>W: proof
  W->>N: submit transaction
  N->>C: receiveShielded(coin), notes.insert(c), inbox.insert(c, blob)
  N-->>D: transaction id, block
  Note over P,C: The payee does not have to be online. It finds the vault later (section 7).
```

### 6.3 Rules for the caller

- The coin must be a **fresh** coin with a new random nonce (`freshCoin`,
  `src/test/coins.ts:89`). It is not a coin of the wallet. The wallet pays for
  it.
- The depositor can keep the note in its private state. It can also recover
  the note later from the inbox with its own key (section 7.3).
- The circuit cannot read the blob. An incorrect blob makes a vault that the
  payee cannot find (section 16, F4).

---

## 7. Process: deliver the note (inbox)

### 7.1 Keys and the payment address

```mermaid
flowchart LR
  subgraph Party["Lane: Each party (offline)"]
    S["Wallet seed"] --> H["HKDF-SHA256<br/>info = private-vault:x25519:v1"]
    H --> SK["X25519 secret key"] --> PK["X25519 public key (encKey)"]
    S --> CK["Wallet coin public key (coinKey)"]
    PK --> A["encodePaymentAddress:<br/>pvault1 + hex(coinKey | encKey | SHA-256(both)[0..4])"]
    CK --> A
  end
```

Source: `encryptionKeysFromSeed`, `contracts/private-vaults-delivery.ts:121`;
`encodePaymentAddress`, `:148`; `decodePaymentAddress`, `:155`.

The seed alone recovers all vaults of a party.

The seed must have 32 bytes or more (`MIN_SEED_SIZE`), as bytes or as hex
text. A shorter seed, or a text that is not hex (for example a mnemonic),
makes `encryptionKeysFromSeed` throw. A short seed gives a key that anyone can
calculate (`docs/AUDIT.md`, LP-05). For a mnemonic wallet, give the BIP-39
seed bytes, not the words.

**Browser DApp (`ui/`).** A browser wallet does not give its seed to a DApp.
Thus the browser makes a random X25519 key one time
(`randomEncryptionKeys`), keeps it in the encrypted private state store, and
shows a backup action (`ui/src/midnight/note-key.ts`). Without the key or its
backup, the party cannot find its vaults.

**Long payment address.** A payout to the party that is not the caller needs
the Zswap encryption public key of that party (section 9). The long form of
the address also holds the Zswap key of the payee:
`pvault1 + hex(coinKey | encKey | zswapEncKey | SHA-256(keys)[0..4])`
(100 bytes). `decodePaymentAddress` accepts the short form (68 bytes) and the
long form. The browser DApp requires the long form.

### 7.2 The sealed note (seal)

```mermaid
flowchart TB
  subgraph Dep["Lane: Depositor DApp (sealNote)"]
    A1["plain = format | encodeNote(note) (304 bytes) | [Zswap keys] | zeros, 384 bytes"]
    A2["contentKey = 32 random bytes"]
    A3["eph = new X25519 key pair"]
    A4["header = 0x01 | ephPub | 0x02"]
    A5["aad = header | contract address"]
    A6["For the payee, then the depositor:<br/>kek = HKDF(X25519(eph, encKey), salt = ephPub | encKey,<br/>info = private-vault:note:v1)<br/>wrap = nonce(24) | XChaCha20-Poly1305(kek, aad)(contentKey)"]
    A7["body = nonce(24) | XChaCha20-Poly1305(contentKey,<br/>aad | wrap_payee | wrap_depositor)(plain)"]
    A8["blob = header | wrap_payee | wrap_depositor | body | 0x01<br/>(603 bytes; 667 bytes in format 0x03)"]
    A1 --> A2 --> A3 --> A4 --> A5 --> A6 --> A7 --> A8
  end
```

Source: `sealNote`, `contracts/private-vaults-delivery.ts:187-207`.

Plaintext formats:

| Format | Plaintext | Made by |
|---|---|---|
| `0x01` | 384 bytes: `0x01` \| note (304) \| zeros | `sealNote(note, address)`: the Node tests |
| `0x02` | 384 bytes: `0x02` \| note (304) \| payee Zswap key (32) \| depositor Zswap key (32) \| zeros | `sealNote(note, address, zswapKeys)`: the developer UI (`ui/`) |
| `0x03` | 448 bytes: `0x03` \| note (304) \| payee Zswap key (32) \| depositor Zswap key (32) \| name length (1) \| name (UTF-8, max 63) \| zeros | `sealNote(note, address, zswapKeys, name)`: the customer app (`app/`) |

With format `0x02`, each party gets the Zswap keys of both parties from the
chain, so it can claim or cancel with no message. `openSealed` gives the
keys, and `scanInbox` puts them in `FoundVault.zswapKeys`.

Format `0x03` adds the vault name: a short text from the depositor for both
parties. `checkVaultName` sets the rules (Unicode NFC, no spaces at the ends,
max 63 bytes, no control characters and no bidirectional controls).
`openSealed` refuses a name that does not obey them, and `scanInbox` puts the
name in `FoundVault.name`. The customer app always writes format `0x03`, also
with an empty name, so that the size does not show if a vault has a name.
`openSealed` refuses format `0x03` in a 603-byte blob, and formats `0x01` and
`0x02` in a 667-byte blob.

Size: header 34 + 2 wraps × 72 + nonce 24 + plain 384 + tag 16 + trailer 1 =
603 bytes (`SEALED_SIZE`). Format `0x03` has a plaintext of 448 bytes: 667
bytes (`SEALED_SIZE_NAMED`). All blobs of one format have the same size. A
scan reads both sizes, so the vaults of an earlier version still show. The last byte
is `0x01`, because the runtime rejects an `Opaque<"Uint8Array">` that ends in a
zero byte.

### 7.3 Open and scan

```mermaid
flowchart TB
  subgraph Party["Lane: Payee or depositor DApp (scanInbox)"]
    S0["For each (commitment, blob) in ledger.inbox"]
    S1{"Size 603 or 667, version 0x01,<br/>2 recipients, trailer 0x01?"}
    S2["shared = X25519(secretKey, ephPub)<br/>kek = HKDF(...)"]
    S3{"A wrap decrypts<br/>with kek?"}
    S4{"The body decrypts with contentKey<br/>and aad | both wraps?"}
    S5{"Format byte 0x01 or 0x02<br/>and zero padding?"}
    S6{"noteCommitment(note)<br/>== the inbox key?"}
    S7{"The commitment is<br/>a leaf of notes?"}
    S8{"BOTH keys of the party (X25519 key<br/>and coin key) are the keys of<br/>payee, or of depositor?"}
    S9{"Role payee: coin.color is in<br/>the accepted colors of the party?"}
    S10{"Party gave its Zswap key: format 0x02,<br/>and that key for each role of the party?"}
    OK["Keep: {commitment, note, role}"]
    IG["Ignore the entry"]
    S0 --> S1
    S1 -- no --> IG
    S1 -- yes --> S2 --> S3
    S3 -- no --> IG
    S3 -- yes --> S4
    S4 -- no --> IG
    S4 -- yes --> S5
    S5 -- no --> IG
    S5 -- yes --> S6
    S6 -- no --> IG
    S6 -- yes --> S7
    S7 -- no --> IG
    S7 -- yes --> S8
    S8 -- no --> IG
    S8 -- yes --> S9
    S9 -- no --> IG
    S9 -- yes --> S10
    S10 -- no --> IG
    S10 -- yes --> OK
  end
```

Source: `openNote`, `contracts/private-vaults-delivery.ts:213-247`;
`roleOf`, `:346`; `scanInbox`, `:368-389`.

Properties:

- The blob is bound to the contract address (in the AAD). It does not decrypt
  for a different contract.
- The body is bound to both wraps. A change to any byte makes the blob fail for
  both recipients.
- The header does not name the recipients. The ephemeral key is new for each
  vault.
- A scan never fails on a bad entry. It ignores the entry.
- A role needs both keys of the party (`ScanIdentity`). The X25519 key only
  lets the party read the note. The coin key gets the payouts. Without this
  rule, a depositor could make a vault with the payee's X25519 key and its own
  coin key: the payee's DApp would show "a vault for you", and each claim
  would pay the depositor (`docs/AUDIT.md`, LP-03).
- In the payee role, the scan accepts only the token colors that the party
  gives (`acceptedColors`). A vault of a token that anyone can mint is
  ignored. The depositor role has no token check: the depositor chose the
  token. An empty `acceptedColors` makes the scan throw.
- The DApps give the accepted colors: `ui/` accepts its demo token, and
  `app/` accepts the tokens in its Settings (default `VITE_ACCEPTED_TOKENS`).
- When the party gives its own Zswap encryption key (`zswapEncKey`, both
  DApps do), the scan accepts only a format 0x02 note that gives this key for
  each role of the party (`ownZswapKeyAgrees`, `:369`). Otherwise the other
  party could make a payout (for example a cancel by the depositor) to a coin
  that the party's wallet cannot see (`docs/AUDIT.md`, LP-04). A party cannot
  check the key of the other party: that is the other party's own risk.
- The scan does not know the terms that the parties agreed. The DApp must
  show the total, start, end, token and the other party before the user
  trusts a vault.

---

## 8. Process: claim

### 8.1 Swimlane sequence

The caller can be the payee, the depositor, or any user with the note opening.
The payout always goes to `note.payee.coinKey`.

```mermaid
sequenceDiagram
  autonumber
  participant D as Caller DApp
  participant PSt as Private state
  participant W as Caller wallet
  participant PS as Proof server
  participant N as Node
  participant C as Contract ledger
  actor P as Payee wallet
  D->>PSt: set {note, coinIndex} (section 10)
  D->>D: now = clock - 30 s
  D->>W: claim(now)
  W->>PSt: witnesses noteOpening, coinIndex
  W->>C: witness notePath reads ledger.notes (local copy)
  W->>W: witness divide
  W->>PS: prove (the proof server sees the full note)
  PS-->>W: proof
  W->>N: submit transaction
  N->>C: check root, nullifier, B - 600 < now <= B (block time B)
  N->>C: nullifiers.insert(nf)
  N->>P: payout coin of value due (shielded output to payee.coinKey)
  N->>C: change coin stays with the contract
  N->>C: notes.insert(next commitment), only if released < total
  N-->>D: result: the next note (private)
```

### 8.2 Circuit logic

```mermaid
flowchart TB
  subgraph Circuit["Lane: claim circuit (contracts/private-vaults.compact:200)"]
    K1["n = noteOpening()<br/>c = noteCommitment(n)<br/>path = notePath(c)"]
    K2{"path.leaf == c?"}
    K3{"notes.checkRoot(root of path)?"}
    K4["nf = noteNullifier(c, rho)"]
    K5{"nf not in nullifiers?"}
    K6["nullifiers.insert(nf)"]
    K7{"checkNow(now):<br/>block time - 600 < now <= block time?"}
    K8["released = releasedAt(n, now)"]
    K9{"released > n.claimed?"}
    K10["due = released - claimed<br/>sent = sendShielded(heldCoin(n), payee.coinKey, due)"]
    K11{"released == total?"}
    K12["Return {n, claimed: total}<br/>(vault complete, no new note)"]
    K13["next = {n, coin: sent.change,<br/>claimed: released, salt: nextSalt(rho, salt)}<br/>notes.insert(noteCommitment(next))"]
    F1["Fail: The path is for a different note"]
    F2["Fail: Unknown note"]
    F3["Fail: The note is already spent"]
    F4["Fail: The time is in the future,<br/>or The time is too old"]
    F5["Fail: Nothing is due"]
    K1 --> K2
    K2 -- no --> F1
    K2 -- yes --> K3
    K3 -- no --> F2
    K3 -- yes --> K4 --> K5
    K5 -- no --> F3
    K5 -- yes --> K6 --> K7
    K7 -- no --> F4
    K7 -- yes --> K8 --> K9
    K9 -- no --> F5
    K9 -- yes --> K10 --> K11
    K11 -- yes --> K12
    K11 -- no --> K13
  end
```

`spendNote` (`:158-171`) does the steps K1 to K7. `heldCoin` (`:174-181`) adds
the `mt_index` from the `coinIndex` witness. An incorrect `mt_index` makes a
coin spend that the chain rejects.

### 8.3 The witnesses and how the circuit checks them

| Witness | Gives | Check in the circuit |
|---|---|---|
| `noteOpening` | The note | Its commitment must be a leaf (through `notePath` and `checkRoot`) |
| `notePath` | The Merkle path of the commitment, from the local ledger copy | `path.leaf == c` and `checkRoot(root)` |
| `coinIndex` | The `mt_index` of the vault coin | The Zswap spend fails with an incorrect index |
| `divide` | Quotient and remainder | `r < duration`, `q * duration + r == numerator` |

Source: `contracts/private-vaults-witnesses.ts:28-48`.

---

## 9. Process: cancel

### 9.1 Payout decision

`cancel` uses the same `spendNote` as `claim` (steps K1 to K7 in 8.2). Then:

```mermaid
flowchart TB
  subgraph Circuit["Lane: cancel circuit (contracts/private-vaults.compact:229)"]
    X1["n = spendNote(now)<br/>released = releasedAt(n, now)"]
    X2["due = released - claimed<br/>(fails if negative)<br/>refund = total - released"]
    X3{"due == 0?"}
    X4["sendShielded(coin, depositor, refund)<br/>one payout"]
    X5{"refund == 0?"}
    X6["sendShielded(coin, payee, due)<br/>one payout"]
    X7["sent = sendShielded(coin, payee, due)<br/>sendImmediateShielded(sent.change, depositor, refund)<br/>two payouts"]
    XE["Vault ends: no new note"]
    X1 --> X2 --> X3
    X3 -- yes --> X4 --> XE
    X3 -- no --> X5
    X5 -- yes --> X6 --> XE
    X5 -- no --> X7 --> XE
  end
```

The sum of the payouts is always `total - claimed`, which is the coin value.
A zero amount is not sent.

### 9.2 Swimlane: cancel by either party

```mermaid
sequenceDiagram
  autonumber
  participant X as Caller DApp (depositor or payee)
  participant W as Caller wallet
  participant PS as Proof server
  participant N as Node
  participant C as Contract ledger
  actor P as Payee wallet
  actor D as Depositor wallet
  X->>X: get the current note (private state or followVault)
  X->>W: cancel(now), with encryption keys of both parties
  W->>PS: prove
  PS-->>W: proof
  W->>N: submit transaction
  N->>C: nullifiers.insert(nf)
  alt due > 0
    N->>P: payout coin (due)
  end
  alt refund > 0
    N->>D: payout coin (refund)
  end
```

The payout to the party that is not the caller needs its encryption public key
in `additionalCoinEncPublicKeyMappings` (plan fact 18). Without it, the wallet
cannot make the output for the other party. The devnet tests take the keys
from the wallet objects (`call`, `src/test/private-vaults.test.ts:170-176`).
The DApps take them from the sealed note (format 0x02) with
`payoutEncKeyMappings` (`contracts/private-vaults-delivery.ts:430`). The key
of the caller always comes from the caller's own wallet. A key in the note
never replaces it, so an incorrect key in the note cannot hide the caller's
own payout (`docs/AUDIT.md`, LP-04).

---

## 10. Process: find and follow a vault from the chain

A party can find all its vaults with only its seed and the chain. It needs no
message from the other party, also after claims by the other party.

### 10.1 Swimlane: findVaultsOnChain

```mermaid
sequenceDiagram
  autonumber
  participant A as Party DApp
  participant IX as Indexer
  A->>IX: queryContractState(contract) (HTTP)
  IX-->>A: contract state (notes, nullifiers, inbox)
  A->>A: scanInbox with own X25519 key, coin key and accepted colors (section 7.3)
  alt no vault found
    A-->>A: return []
  else one or more vaults
    A->>IX: subscribe contractActions(address, offset height 0) (WebSocket)
    loop each call of the contract, then stop after 3 s with no message
      IX-->>A: entryPoint, identifiers, raw tx, height, zswapStartIndex, zswapEndIndex
    end
    loop each found vault
      A->>A: find the createVault call with an output for the note coin
      A->>A: firstCoinIndex = coinIndexInTx(call) (section 10.3)
      A->>A: state = followVault(first note, firstCoinIndex) (section 10.2)
    end
  end
```

Source: `findVaultsOnChain`, `src/private-vault-scan.ts:245-267`;
`vaultCalls`, `:72-112`.

The scan reads **all** calls of the contract. Thus the indexer does not learn
which vault the party is interested in.

### 10.2 followVault

```mermaid
flowchart TB
  subgraph Follow["Lane: Party DApp (followVault, src/private-vault-scan.ts:206)"]
    F0["note = first note, coinIndex = firstCoinIndex, claims = 0"]
    F1{"nullifierOf(note)<br/>in ledger.nullifiers?"}
    F2["Return open {note, coinIndex, claims}"]
    F3["spender = the claim or cancel call whose<br/>public transcript pushes the nullifier"]
    F4{"spender found?"}
    F5["Throw: no claim or cancel has it"]
    F6{"spender is cancel?"}
    F7["Return cancelled {closedBy, claims}"]
    F8["now = callTime(spender)<br/>(the two 8-byte cells before the lt operations<br/>must be now and now + 600)"]
    F9["next = noteAfterClaim(note, now)<br/>claims = claims + 1"]
    F10{"next is undefined?<br/>(released == total)"}
    F11["Return complete {closedBy, claims}"]
    F12{"noteCommitment(next)<br/>is a leaf of notes?"}
    F13["Throw: the calculated next note is not in the tree"]
    F14["coinIndex = coinIndexInTx(spender, next.coin)<br/>note = next"]
    F0 --> F1
    F1 -- no --> F2
    F1 -- yes --> F3 --> F4
    F4 -- no --> F5
    F4 -- yes --> F6
    F6 -- yes --> F7
    F6 -- no --> F8 --> F9 --> F10
    F10 -- yes --> F11
    F10 -- no --> F12
    F12 -- no --> F13
    F12 -- yes --> F14 --> F1
  end
```

`noteAfterClaim` (`contracts/private-vaults-tracking.ts:58-69`) calculates:

| Field of the next note | Value |
|---|---|
| `claimed` | `releasedAt(note, now)` |
| `coin.nonce` | `changeNonce(note.coin.nonce)` (domain `midnight:kernel:nonce_evolve/2`) |
| `coin.color` | Not changed |
| `coin.value` | `total - claimed'` |
| `salt` | `nextSalt(rho, salt)` |
| Other fields | Not changed |

Why the leaf check is sufficient: the commitment hides `rho` and `salt`. Only a
party with the opening can make it. If the calculated commitment is a leaf,
the calculation is the note that the claim inserted.

### 10.3 The coin mt_index

```mermaid
flowchart TB
  subgraph Idx["Lane: Party DApp (coinIndexInTx, src/coin-index.ts:57)"]
    I1["treeCommitments(tx):<br/>guaranteed offer, then fallible offers by segment id,<br/>in each offer: outputs, then transients"]
    I2["target = ZswapOutput.newContractOwned(coin, 0, contract).commitment"]
    I3{"position = index of target<br/>in the list, found?"}
    I4{"zswapEnd - zswapStart<br/>== length of the list?"}
    I5["mt_index = zswapStart + position"]
    E1["Throw: no output for that coin"]
    E2["Throw: the counts do not agree"]
    I1 --> I2 --> I3
    I3 -- no --> E1
    I3 -- yes --> I4
    I4 -- no --> E2
    I4 -- yes --> I5
  end
```

Use it only for a transaction that succeeded entirely. If a fallible segment
fails, its commitments are not in the tree.

The tests use a second way as an independent check: `contractCoinMtIndex`
(`src/test/coins.ts:114`) asks the indexer for the zswap indexes of one
transaction. Only the tests use it.

---

## 11. Process: concurrent calls and the retry

Two calls made from the same contract state can conflict. The cause is the
ledger gas estimate (midnight-ledger#903, issue #1 of this repository). This
item is open.

### 11.1 Race on one note

```mermaid
sequenceDiagram
  autonumber
  participant P as Payee DApp
  participant D as Depositor DApp
  participant N as Node
  participant C as Contract ledger
  Note over P,D: Both read the same ledger state and prove at the same time
  P->>N: claim(now) on note k
  D->>N: cancel(now) on note k
  N->>C: first transaction: nullifiers.insert(nf_k), success
  N-->>D: second transaction: fails<br/>(The note is already spent, or FailFallible, or rejected)
  Note over D: Not retried if the note is spent
```

### 11.2 Retry rule (DApp)

```mermaid
flowchart TB
  subgraph DApp["Lane: Caller DApp (callWithRetry, src/test/private-vaults.test.ts:205)"]
    R1["Call the circuit"]
    R2{"Result?"}
    R3["Success"]
    R4{"Error is FailFallible<br/>or submitTx rejected?"}
    R5["Throw the error<br/>(for example: The note is already spent)"]
    R6["Wait 15 s (the wallet frees the coins)"]
    R7["Build the call again from the new ledger state<br/>and submit one more time"]
    R1 --> R2
    R2 -- success --> R3
    R2 -- error --> R4
    R4 -- no --> R5
    R4 -- yes --> R6 --> R7
  end
```

After FailFallible, nothing of the fallible part is on chain. The tokens do not
move. Only the fee is lost. After a rejection at submission, nothing is on
chain and no fee is lost.

---

## 12. The NIGHT vault

`contracts/vaults.compact` holds NIGHT (unshielded). All vault data is public.

### 12.1 Data

| Field | Contents |
|---|---|
| `vaults: Map<Uint<64>, Vault>` | `depositor` (hash of the depositor secret key and the vault id), `payee`, `refundTo`, `total`, `claimed`, `start`, `end` |
| `nextVaultId: Counter` | The id of the next vault |

`depositorKey(id, sk) = persistentHash([pad(32,"escrow:vault:depositor"), id, sk])`
(`contracts/vaults.compact:59`). The vault id is in the hash, so two vaults of
one depositor do not show the same key.

The depositor secret key `sk` comes from a root secret that the user can
recover: `sk = vaultsSecretKeyFrom(root) = HKDF-SHA256(root, info =
"night-vault:depositor:v1")` (`contracts/witnesses.ts:32`). The root is the
wallet seed in Node.js, and the note key of the private vault in the browser
(`ui/`), which is in the recovery key file. If the store is lost, the root
gives the same key, and the depositor can still cancel (`docs/AUDIT.md`,
LP-06). `createVaultsPrivateState` has no random default key. The private
state store has a password that the caller gives (`src/providers.ts`,
`PrivateStore`); the tests use `ephemeralStore()`, a new store with a random
password.

### 12.2 Swimlane

```mermaid
sequenceDiagram
  autonumber
  actor D as Depositor
  actor X as Any user
  participant C as NIGHT vault contract
  actor P as Payee address
  actor R as refundTo address
  D->>C: createVault(payee, refundTo, amount, start, end)
  C->>C: check amount > 0, end > start
  C->>C: id = nextVaultId, receiveUnshielded(NIGHT, amount)
  C->>C: vaults.insert(id, {depositorKey(id, sk), ...})
  X->>C: claim(id, now)
  C->>C: check vault exists, checkNow(now), released > claimed
  C->>P: sendUnshielded(due)
  C->>C: update claimed, or remove the vault when released == total
  D->>C: cancel(id, now)
  C->>C: check vault exists, checkNow(now), depositorKey(id, sk) == vault.depositor
  C->>P: sendUnshielded(due), if due > 0
  C->>R: sendUnshielded(refund), if refund > 0
  C->>C: vaults.remove(id)
```

Differences from the private vault:

| | NIGHT vault | Private vault |
|---|---|---|
| Who can claim | Any user (the payout goes only to the payee) | Any user with the note opening |
| Who can cancel | Only the depositor (secret key) | The depositor and the payee |
| Vault id | Public counter | No id. A note commitment |
| Data on chain | All fields | Commitments, nullifiers, sealed notes |

---

## 13. The demo token

`contracts/demo-token.compact` is a test token for the private vault. It is not
part of the vault.

- `mint(recipient, amount, nonce)` mints `amount` to the wallet `recipient`.
  Any user can mint any amount.
- The color is `tokenType(pad(32, "midstream:demo-token:"), contract address)`.
- The caller must give a new random nonce for each mint.
- The minter knows the nonce of the minted coin. Thus a test never gives the
  minted coin to the vault. It gives a fresh coin, and the wallet pays for it
  from the minted coin.

Do not deploy this contract as a real currency.

---

## 14. Build and test process

### 14.1 `make test` (full run from a stopped network)

```mermaid
flowchart LR
  subgraph Dev["Lane: Developer"]
    M["make test"]
  end
  subgraph Build["Lane: Compiler"]
    B1["compact compile:<br/>vaults, demo-token, private-vaults<br/>(with proving keys)"]
  end
  subgraph Docker["Lane: Docker network"]
    E1["env-up: node, indexer, proof server"]
    E2["env-down"]
  end
  subgraph Setup["Lane: Setup scripts"]
    S1["wait-dust: wait for DUST of the genesis wallet"]
    S2["fund-wallets: 20,000 NIGHT to depositor,<br/>payee, outsider, register for DUST, wait for DUST"]
  end
  subgraph Tests["Lane: vitest (one file at a time)"]
    T1["vaults.test.ts (4)"]
    T2["demo-token.test.ts (3)"]
    T3["private-vaults.test.ts (17)"]
    T4["private-vault.privacy.test.ts (4)"]
  end
  M --> B1 --> E1 --> S1 --> S2 --> T1 --> T2 --> T3 --> T4 --> E2
```

The devnet test files run one at a time (`--no-file-parallelism`), because
they use the same wallets. The order in the diagram is an example. Last result:
28 of 28 tests pass.

### 14.2 Test coverage by process

The in-memory names are `describe` blocks in `src/test/private-vaults.sim.test.ts`.
The devnet names are `describe` blocks in `src/test/private-vaults.test.ts`.

| Process | In memory (`make test-sim`, 109 tests) | Devnet |
|---|---|---|
| Create | "createVault" (5 tests) | "create, claim two times, claim the rest" |
| Claim | "claim" (12 tests, with the time limits) | "create, claim two times, claim the rest" |
| Incorrect opening | "incorrect opening" | Not on devnet |
| Cancel | "cancel" (both parties, outsider, the old-time attack) | "cancel by either party (Phase 4)" |
| Note tree and nullifiers | "note tree and nullifiers" | Not on devnet |
| Note tracking | "note tracking without messages" (with `callTime`) | "note tracking without messages (Phase 6)" |
| Public state | "public state" | `private-vault.privacy.test.ts` |
| Delivery | `private-vaults-delivery.sim.test.ts` (17 tests) | "encrypted delivery (Phase 5)" |
| Races | Not possible in memory | "races (Phase 3)" |
| NIGHT vault | `vaults.sim.test.ts` (with the time limits) | `vaults.test.ts` |

### 14.3 The privacy proof (devnet)

`src/test/private-vault.privacy.test.ts` runs create, claim, claim, cancel. It
records 35 secret values. Then it searches all public data for each value:

- the decoded ledger and the serialized contract state;
- the public transcript and effects of each call;
- each complete serialized transaction.

A number is searched as little-endian and as big-endian bytes. A control test
shows that the same search finds the values that are public on purpose (the
commitment, the nullifiers, each `now`).

---

## 15. Verification checklist

Use this list to verify the design. "Test" names the test that shows the
property.

### 15.1 Funds

| ID | Property | Code | Test |
|---|---|---|---|
| V1 | The contract takes exactly `total` of the token at create | `:190`, `:192` | sim "takes the coin…" |
| V2 | A claim pays only `released - claimed`, and only to `payee.coinKey` | `:203-210` | sim "pays the linear amount…", "lets any user with the note…" |
| V3 | A claim never pays more than `total` in sum | `releasedAt` ≤ total, `claimed` increases | sim "pays the remainder at the end…" |
| V4 | A cancel pays `due` to the payee and `total - released` to the depositor; the sum is the coin value | `:229-248` | sim cancel tests (both parties) |
| V5 | The caller cannot change who gets the funds | Payouts use the keys from the note; the note is bound by its commitment | sim "lets any user with the note…" |
| V6 | A note can be spent only one time | `:166-168` | sim "rejects a spent note…" |
| V7 | `now` cannot be after the block time | `checkNow`, `:133` | sim "rejects a time after the block time" (claim and cancel, both vaults) |
| V8 | `now` cannot be 600 s or more before the block time. Thus the depositor cannot take back what is due (F1) | `checkNow`, `:134`; NIGHT vault `contracts/vaults.compact:98` | sim "rejects a time that is maxNowDelay() or more before the block time…", "the depositor cannot cancel with an old time…" (both vaults) |

### 15.2 Authorization

| ID | Property | Code | Test |
|---|---|---|---|
| V9 | Without the opening, no claim or cancel is possible | `spendNote` | sim "an outsider without the opening…" (3 tests) |
| V10 | A changed field of the note fails | Commitment check | sim "incorrect opening" (each field) |
| V11 | A path for a different leaf fails | `:164` | sim "rejects a path for a different leaf" |
| V12 | A proof against an old root is valid | `HistoricMerkleTree.checkRoot` | sim "accepts a claim with a proof against an old root…" |

### 15.3 Privacy

| ID | Property | Code | Test |
|---|---|---|---|
| V13 | No note field is in the public state or transactions | `disclose` only on commitment, nullifier, `now`, coin ops | `private-vault.privacy.test.ts` |
| V14 | A nullifier does not show its commitment | Different domain, secret `rho`, `:113` | sim "gives a nullifier that is different…" |
| V14a | Two different notes never have the same nullifier | `c` in the nullifier, `:113` | sim "gives different nullifiers to two notes with the same rho and salt (LP-02)", `audit-poc` AUDIT-02 |
| V15 | All sealed notes of one format have the same size | `SEALED_SIZE`, `SEALED_SIZE_NAMED` | delivery sim tests |
| V16 | The scan does not show the vault of interest to the indexer | `vaultCalls` reads all calls | Code review only |

### 15.4 Delivery and tracking

| ID | Property | Code | Test |
|---|---|---|---|
| V17 | The payee finds the vault with only its seed and the chain | `findVaultsOnChain` | devnet "the payee, with only the chain…" |
| V18 | A bad inbox entry is ignored, and the scan does not fail | `scanInbox` | devnet "a vault with a garbage ciphertext…" |
| V19 | The depositor recovers all its vaults with its seed | `scanInbox` role check | devnet "the depositor recovers all its vaults…" |
| V19a | A vault with only one key of a role, or a payee vault of a token that the party does not accept, is ignored | `roleOf`, `scanInbox` | sim "scan identity checks (LP-03)", `audit-poc` AUDIT-03 |
| V19b | With its Zswap key, a party ignores a vault whose note does not give that key for its role; the caller's own payout key comes from its wallet | `ownZswapKeyAgrees`, `payoutEncKeyMappings` | sim "Zswap keys for the payouts (LP-04)", `audit-poc` AUDIT-05 |
| V20 | Either party follows the vault after claims, with no message | `followVault` | devnet Phase 6 tests (2) |
| V21 | The calculated change nonce is the nonce of the circuit | `changeNonce` | sim "calculates the change nonce…" (3 claims) |
| V22 | The follower reads the correct `now` from the transcript | `callTime`, `src/private-vault-scan.ts:172` | sim "callTime reads `now` from the public transcript…"; devnet Phase 6 tests |

---

## 16. Findings for the review

I found these items when I read the code for this document.

| ID | Item | Status |
|---|---|---|
| F1 | A depositor could cancel with an old `now` | **Fixed** (both vaults) |
| F2 | THREAT-MODEL.md section 3.3 was out of date | **Fixed** |
| F3 | The scan reads the state and the calls at two different times | Known limit. The scan fails safe |
| F4 | The circuit cannot verify the sealed note | Known limit (threat model 3.4) |
| F5 | The proof server gets the full note | Known limit (threat model 3.3) |
| F6 | Concurrency | Open. Waits for midnight-ledger#903 |

### F1. A depositor could cancel with an old `now` (fixed)

**Fault:** Each circuit checked only that `now` was **not after** the block
time (`blockTimeGte(now)`). No check stopped a `now` far **before** the block
time.

**Result of the fault:** The depositor could cancel with an old `now`. The
released amount was then smaller, and the refund was larger. The lowest `now`
that passed was the time of the last claim (or the start time, if there was no
claim). Before that time, `released - claimed` is negative, and the circuit
fails. Thus the depositor could take back the amount that was released after
the last claim, but that the payee did not claim yet.

Example: total 1,000, start 0, end 1,000, no claim. At time 900, the payee can
claim 900. The depositor cancels with `now = 1`. The payee gets 1, and the
depositor gets 999.

The fault was in `cancel` of the private vault and in `cancel` of the NIGHT
vault. An old `now` in a claim, or in a payee cancel, only hurts the caller.

**Fix:** `checkNow` also asserts `blockTimeLt(now + maxNowDelay())`, with
`maxNowDelay() = 600` (section 3.4):

- private vault: `contracts/private-vaults.compact:126-135`, called from
  `spendNote` (claim and cancel);
- NIGHT vault: `contracts/vaults.compact:90-99`, called from `claim` and
  `cancel`.

`now` was already public, so the second check shows nothing more.

The second time check adds a second `lt` operation to the public transcript.
`callTime` (`src/private-vault-scan.ts:172`) now expects the two cells `now`
and `now + 600`, and gives `now`.

**Tests (in memory):**

| Test | Vault |
|---|---|
| "rejects a time that is maxNowDelay() or more before the block time, and accepts one second less" (claim) | Both |
| "the depositor cannot cancel with an old time to take back what is due to the payee": the attack of the example fails; the oldest time that passes pays the payee 301 of 900 | Both |
| "a cancel with the time of the block pays the payee all that is due" | Private |
| "callTime reads `now` from the public transcript of a claim and of a cancel" | Private |

**Remaining risk:** the depositor can move a cancel back by up to 599 s
(section 3.4).

### F2. THREAT-MODEL.md section 3.3 was out of date (fixed)

It said that `contractCoinMtIndex` asks the indexer for one transaction. Phase
8 changed the chain scan: it gets the zswap indexes of all calls in its
subscription. Only the tests use `contractCoinMtIndex` now. Section 3.3 now
says this. Section 4 also had the statement "the depositor cannot take back
what is due", which was not true before the F1 fix. It now gives the 599 s
limit.

### F3. The scan reads the state and the calls at two different times

`findVaultsOnChain` reads the contract state, then subscribes for the calls.
If a call comes between the two reads, the state can be older than the call
list. That is safe. If the state is newer than the call list, `followVault`
throws "no claim or cancel has it". The scan also stops after 3 s with no
message (`idleMs`), so a slow indexer can give an incomplete list. In both
cases, the scan fails with an error. It does not give an incorrect vault. Run
the scan again.

### F4. The circuit cannot verify the sealed note

A depositor can write garbage, or a note for a different vault, to the inbox.
The payee then cannot find the vault. This is known (`THREAT-MODEL.md`,
section 3.4). The payee must not think that it is paid until its scan finds
and verifies the vault.

### F5. The proof server gets the full note

The witnesses go to the proof server. Use a proof server that the party
controls. This is known (`THREAT-MODEL.md`, section 3.3).

### F6. Concurrency is open

See section 11. It waits for midnight-ledger#903 (issue #1).
