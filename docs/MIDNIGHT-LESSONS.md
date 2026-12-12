# Building on Midnight: lessons, gotchas and best practices

This document records what we learned when we built the escrow (NIGHT timed
vault) and midstream (NIGHT vault and private shielded vault) projects on
Midnight, from 2026-12-09 to 2026-12-10.

Each item is a measured result or an observed failure. The evidence is in
`docs/private-vault/PROGRESS.md`, `DESIGN.md` and `THREAT-MODEL.md`.

Toolchain for these results: `compact` CLI 0.5.3, compiler 0.36.1 (language
0.28.0), midnight-js 5.0.1, wallet SDK 2.0.1, `ledger-v9` 1.0.2,
compact-runtime 0.21.0, local node 2.1.101, indexer 4.4.101. A different
version can give different results. Make the measurement again after an
upgrade.

---

## 1. The ten most important items

1. **Two transactions made from the same contract state can conflict**,
   although they touch different data. The client declares the gas from the
   state at build time. If a different transaction changes the same Merkle
   tree or `Set` first, the declared gas is too low. The node rejects the
   transaction ("ran out of gas budget"). Cause: midnight-ledger#903 (open).
   Build a retry from the new state into each DApp (section 5).
2. **Upgrade to midnight-js 5.0.1 or later.** With 5.0.0, the losing
   transaction of a race went on chain as `FailFallible` and lost its DUST
   fee. With 5.0.1, the node rejects it at submission, and no fee is lost.
3. **A new wallet cannot deploy immediately.** After the DUST registration,
   the first DUST coin is too small to pay for a deploy ("could not balance
   dust"). Wait until each wallet has at least 2 DUST.
4. **Do not run devnet test files in parallel.** Vitest runs files in
   parallel by default. Files that use the same wallets spend the same coins
   and DUST. Use `--no-file-parallelism`.
5. **A ledger cell is at most 32,768 bytes serialized.** The maximum
   `Opaque<"Uint8Array">` payload is 32,764 bytes (measured). The compiler
   does not stop a larger value. The error comes at run time.
6. **An `Opaque<"Uint8Array">` must not end in a zero byte.** The runtime
   rejects it. Add a trailing `0x01` to each blob.
7. **The change coin of `sendShielded` uses a different nonce domain from the
   payout coin.** Change: `midnight:kernel:nonce_evolve/2`. Payout:
   `midnight:kernel:nonce_evolve`. If you calculate the change coin off chain,
   use the correct domain.
8. **The return value of an exported circuit is not public.** Only a
   randomized commitment is in the transaction. Use it to give private data
   (for example a new note) back to the DApp.
9. **The witnesses go to the proof server.** The proof server sees all
   private inputs. Each party must use a proof server that it controls.
10. **A time check with only `blockTimeGte(now)` lets the caller use an old
    `now`.** Also put an upper limit on the age of `now` (section 3.4).

---

## 2. Toolchain and dependencies

### 2.1 Versions

- Keep all `@midnight-ntwrk/midnight-js-*` packages on the same version.
- **The wallet SDK can bring its own copy of `ledger-v9`.** Wallet SDK 2.0.0
  had `ledger-v9` 1.0.0, and midnight-js 5.0.1 had 1.0.2. Two copies of the
  ledger in one process cause faults that are difficult to find. After an
  upgrade, run `yarn why @midnight-ntwrk/ledger-v9` and make sure that there
  is only one copy.
- midnight-js 5.0.1 fixes the same class of gas fault for the Zswap
  commitment tree (`writeCoin`, midnight-ledger#839). It does not fix the
  fault for contract trees and sets (#903).
- An upgrade of the compiler is not always necessary. The reference
  repository `midnight-examples` used compiler 0.37.0 and midnight-js 6.0.0,
  but all the features that we needed compiled with 0.36.1. Make a feature
  check before you upgrade (section 2.3).

### 2.2 Compile

- `compact compile` makes the proving keys. The devnet tests need them. This
  is slow.
- `compact compile --skip-zk` makes only the JavaScript. It is fast, and it
  is sufficient for the in-memory (sim) tests. It deletes the keys.
- In a Makefile, use the key file (for example `keys/claim.prover`) and the
  JavaScript file as two different targets. Then Make compiles again only
  when necessary.

### 2.3 Measure the circuit size

- Use `zkir-v3 mock-compile <file.zkir>` from
  `~/.compact/versions/<version>/<platform>/`. It gives `k` (the circuit has
  2^k rows) and the number of rows.
- Before you start a design, make one scratch contract that uses each feature
  that you need. Compile it and measure each circuit. This is fast, and it
  shows a problem before you write the real contract.

Measured sizes (compiler 0.36.1):

| Feature | k | Rows |
|---|---|---|
| `Map<Bytes<32>, Opaque<"Uint8Array">>` insert | 8 | 130 |
| `List<Opaque<"Uint8Array">>` pushFront | 7 | 60 |
| `Map<Bytes<32>, Bytes<512>>` insert | 11 | 1,362 |
| `HistoricMerkleTree<20, Bytes<32>>` insert | 13 | 2,040 |
| Merkle path root, `checkRoot`, `Set` member and insert, `blockTimeGte` | 13 | 2,750 |
| `mintShieldedToken` | 14 | 9,722 |
| `sendShielded` | 15 | 17,661 |
| `receiveShielded` + `sendImmediateShielded` | 15 | 23,374 |
| 3 × `emit(Misc {…})` events | **18** | **234,827** |

Proof time on Apple Silicon (local proof server): k15 about 4 s, k16 about
10 s, k17 about 20 s.

---

## 3. Compact language and contract design

### 3.1 Data types and size

- **A `Bytes<N>` argument costs about 2.4 rows for each byte.** 512 bytes is
  k11, 4 KiB is k14, 64 KiB is k18.
- **An `Opaque<"Uint8Array">` costs a constant size in the circuit.** The
  circuit sees only a hash. Use it for a ciphertext or other large data that
  the circuit does not have to read.
- An `Opaque` value is stored as its bytes. It is **not** hidden. The circuit
  **cannot** check its length or its content. The DApp that reads it must
  check it.
- **Events (`emit(Misc {…})`) are expensive.** The payload is `Bytes<256>`, so
  all bytes go in the circuit (k18 for 3 events). midnight-js 5.0.0 says that
  `Misc` emission is not verified end to end. Use a `Map` with an `Opaque`
  value.

### 3.2 Limits

| Limit | Value |
|---|---|
| One ledger value (cell), serialized | 32,768 bytes. Error: `Cell exceeded maximum bound of 32768` |
| Maximum `Opaque<"Uint8Array">` payload (measured) | 32,764 bytes (the encoding adds 4) |
| One transaction, serialized | 1 MiB |
| Persistent bytes written for each block | 50,000 bytes. One transaction can use about 65 %, thus about 32,500 bytes |

The compiler accepts `Bytes<N>` up to 1 MiB with `--skip-zk`. The compiler
limit is not the limit that applies.

### 3.3 Ledger structures and concurrency

- `HistoricMerkleTree.insert`, `Map.insert` and `List.pushFront` do not read
  the ledger (no `popeq` in the transcript). Thus they do not conflict on a
  read. They can still conflict on gas (#903).
- **`List.pushFront` conflicts more than a `Map` keyed by a unique value.**
  Measured: 20 of 40 races failed with a `List`, and 0 of 40 with a `Map`
  keyed by the note commitment.
- **`HistoricMerkleTree` depth:** each level adds 25 rows to a circuit that
  checks a path. `k` did not change from depth 16 to 32. Each insert costs
  about 98 bytes of written data for each level. Depth 24 (16,777,216
  leaves) is a good value.
- **The history of a `HistoricMerkleTree` has no limit.** It adds about 100
  bytes of contract state for each insert.
- **`resetHistory()` breaks concurrency.** A proof that uses an old root fails
  after a reset ("Unknown note"). A reset after each insert makes any two
  calls in the same block conflict. If the state size becomes a problem, use
  a prune circuit with a time limit.
- To remove an entry from a `Set` links the spend to the entry. For privacy,
  use a Merkle tree of commitments and a `Set` of nullifiers (do not remove
  the commitment).

### 3.4 Time

- `blockTimeGte(now)` only proves that `now` is **not after** the block time.
  It does not stop a `now` that is far in the past. If an old `now` helps the
  caller (for example, a cancel that gives a larger refund), also assert an
  upper limit: `assert(blockTimeLt(now + MAX_DELAY))`. `MAX_DELAY` must be
  more than the time from the proof to the block.
- `now` is public. `blockTimeGte` pushes it into the transcript as an 8-byte
  little-endian cell (trailing zero bytes are dropped).
- In the DApp, use `now = clock - 30 s`, so that the block time is after
  `now` when the transaction is in a block.

### 3.5 Arithmetic

- Compact has no division in a circuit. Get the quotient and remainder from a
  witness, and check them in the circuit: `r < d` and `q * d + r == n`.

### 3.6 Identity and authorization

- **Compact cannot verify the caller's unshielded address.**
  `kernel.caller()` records `none` off chain for a wallet call, and the call
  then fails on chain. The standard library has no BIP-340 Schnorr verify.
  `ownPublicKey()` comes from a witness, so do not trust it.
- Thus you cannot gate a circuit on a `UserAddress`. Options:
  - Let anyone call, but send the funds only to a stored address (a claim
    needs no authorization if it can only pay the payee).
  - Use a secret: knowledge of a note opening, or a hash preimage, is the
    authorization.

---

## 4. Shielded tokens and coins

- **A new vault coin must be a fresh coin with a new random nonce.** It is
  not a coin from the wallet. The wallet pays for it when it balances the
  transaction.
- `sendShielded` sends the change back to the contract by itself. **Do not
  call `receiveShielded` on the change.**
- The change nonce is
  `upgradeFromTransient(transientHash([field("midnight:kernel:nonce_evolve/2"), degradeToTransient(nonce)]))`.
  It depends only on the input nonce. Thus the change coin is deterministic.
  A party can calculate it off chain with no message.
- **A payout to a party that is not the caller needs
  `additionalCoinEncPublicKeyMappings`.** Map the encryption keys of all
  parties that can get a coin.
- **To spend a contract coin, you need its `mt_index`** (the position in the
  Zswap commitment tree):
  - `mt_index = zswapStartIndex + position of the output in the transaction`.
  - Tree order: the guaranteed offer, then the fallible offers by segment id.
    In each offer: the outputs, then the transients.
  - **A `HistoricMerkleTree` insert in the same call moves the received coin
    into a fallible offer.** Code that reads only the guaranteed offer finds
    no output. Read all offers.
  - Check the count: `zswapEndIndex - zswapStartIndex` must be equal to the
    number of commitments that you found.
  - Use this only for a transaction that succeeded entirely. If a fallible
    segment fails, its commitments are not in the tree.
  - Get `zswapStartIndex` for all calls from one indexer subscription. If you
    ask for one transaction by its id, the indexer operator learns which
    transaction interests you.
- **The number of shielded outputs of a call is public.** If a circuit has
  branches with a different number of outputs (for example, 1 or 2 payouts),
  an observer can see which branch it took. Also, do not send a zero-value
  coin.
- Plan fact "about 3 coin operations for each circuit, then
  `EffectsCheckFailure 186`" did not hold. A cancel with 5 coin operations
  (spend, payout, change, transient spend, second payout) succeeded on node
  2.1.101 / ledger 9. It is not tested on Preview or Preprod.

---

## 5. Transactions, races and the retry

### 5.1 What happens in a race

| Case | Result (midnight-js 5.0.1) |
|---|---|
| Two inserts into the same tree, built from the same state | Often one is rejected: "ran out of gas budget" at pre-dispatch or from the mempool |
| Two claims on different vaults, built from the same state | Often the second is rejected: "ran out of gas budget" |
| A claim and a cancel on the same coin | The node rejects the second: "double-spend attempt with nullifier" |
| Any of these with midnight-js 5.0.0 | The loser can go on chain as `FailFallible`. The tokens do not move, but the DUST fee is lost |

Other node errors that we saw:

- `1010 Custom error: 138` (`BalanceCheckOverspend`): "invalid balance … for
  token Dust". The DUST fee was too low.
- `1010 Custom error: 196`, and "could not balance dust": two processes spent
  the same wallet coins.

### 5.2 Retry rule

1. Call the circuit.
2. If the error is `FailFallible` or a rejection at submission, wait about
   15 s (the wallet frees its coins), build the call again from the **new**
   ledger state, and submit one more time.
3. If the error is from the contract (for example "The note is already
   spent"), do not retry.

A larger gas margin also stops the rejections, but it costs +60 % to +150 %
in fees for each call. We did not use it.

### 5.3 Fallible and guaranteed parts

- A failed fallible segment rolls back its wallet inputs and its contract
  coins. Only the fee is lost.
- The client declares the gas of the guaranteed transcript as about 1.2 times
  its cost on the build-time state. Written bytes have no margin when the call
  deletes as much as it writes.

---

## 6. midnight-js and the indexer

- **midnight-js 5.0.x: `res.public.tx` is a `LedgerTransaction` handle**, not
  a decoded transaction. Decode it with `tx.deserialize({ v9: Transaction })`.
- Deserialized transcript cells are `Uint8Array` with the trailing zero bytes
  dropped. Pad each cell to the length of its alignment before you compare.
- A `HistoricMerkleTree` insert does not push the leaf into the transcript.
  To check a calculated leaf, use the tree in the contract state
  (`findPathForLeaf`).
- Useful indexer queries: the subscription `contractActions(address, offset:
  BlockOffset)`; `ContractCall` has `entryPoint`, `state` and `transaction`;
  `RegularTransaction.fee`; `Block.ledgerParameters`. Read the schema with
  introspection, because it changes between versions.
- If you read the contract state and then subscribe for the calls, the two
  can be from different times. Make the code fail with an error (not give a
  wrong result) if they do not agree, and run it again.
- A subscription that stops after a fixed idle time can give an incomplete
  list on a slow indexer.
- **`levelPrivateStateProvider` has two levels: private state and signing
  keys.** `privateStateStoreName` names only the first. The signing key
  level has the default name `signing-keys` for all stores of an account, in
  the same database, and it keeps the password of the first store that
  used it. Thus two stores of one account with different passwords fail
  with "The password does not match this store" (`wrong-key`). With a
  separate password for each store, also set `signingKeyStoreName` for each
  store (see `src/providers.ts`).

---

## 6a. Browser UI

Measured with the `ui/` workspace: Vite 8.3.5, React 19, midnight-js 5.0.1,
DApp Connector API 4.1.0.

- **Vite 8 loads the WASM packages without a plugin.** `vite-plugin-wasm` and
  `vite-plugin-top-level-await` are not necessary. The dev server still needs
  `optimizeDeps.exclude` for `@midnightntwrk/ledger-v9`,
  `@midnightntwrk/onchain-runtime-v4` and `@midnight-ntwrk/midnight-js-protocol`.
  Without it, the page fails with
  `Cannot access '__wbindgen_start' before initialization`.
- **`compact-runtime` 0.21.0 has its own copy of `onchain-runtime-v4`**
  (4.0.0, the root has 4.0.2). Add `resolve.dedupe` for it, so that the page
  has one WASM instance.
- **Do not import a file that uses `node:` modules or `Buffer`.**
  `contracts/index.ts` uses `node:path`. The UI imports the generated contract
  JS and the witness files directly. Shared code uses
  `crypto.getRandomValues` and `@noble/hashes`.
- **`fromHex` of `midnight-js-utils` returns a `Buffer`.** The UI needs the
  `buffer` and `process` polyfills (`vite-plugin-node-polyfills`).
- **Give `window.WebSocket` to `indexerPublicDataProvider`.** The default
  comes from `isomorphic-ws`, which has no named export in the browser build.
- **A browser wallet does not give its seed.** A key that the Node tests get
  from the seed needs a different source in the browser (here: a random key
  with a backup).
- **A browser DApp needs the Zswap encryption key of the other party** for a
  payout to it (`additionalCoinEncPublicKeyMappings`). Lace gives only the
  keys of its own wallet (`getShieldedAddresses`). Deliver the keys of the
  parties with the data of the contract.
- **The DApp serves the proving keys.** The private vault keys are 315 MB.
  The site is about 385 MB. A host must serve large static files.
- **Keep secrets in a persistent private state store.** Use
  `levelPrivateStateProvider` with `cryptoBackend: 'webcrypto'` (IndexedDB),
  with a canary entry, so that an incorrect passphrase fails at unlock time.
- **Do not reuse one private state provider for two contracts.** midnight-js
  keeps the contract address in the provider during a call.
- **A UI workspace can break the Node wallet SDK.** The browser polyfills
  (`crypto-browserify`) need `bn.js` 4. In a yarn workspace, this moved
  `bn.js` 4 to the root `node_modules`, and the wallet SDK node client and
  `@polkadot/util` each got their own copy of `bn.js` 5. Then every
  `submitTransaction` failed with `SubmissionError` and the cause
  `Expected BN, actual <block number>`, after the node accepted the
  transaction. Keep `bn.js` 5 as a root dependency, so that one copy is at
  the root. To see the cause, print the error with `util.inspect`: the reason
  is two levels down in `cause`.
- **A key from `signData` does not work.** The wallet signs
  `midnight_signed_message:<size>:` followed by the data, with the
  unshielded key. The ledger's Schnorr signing uses random data: two
  signatures of the same message are different, and both verify (tested
  with `compact-runtime` `signData` and with 1AM, 2026-12-11). Also, 1AM
  refuses a second request that is identical to an earlier one ("Duplicate
  request — a similar request is already pending"), also after a page
  reload. Thus a DApp cannot derive a stable secret from a wallet
  signature. To verify a signature, use the ledger's `verifySignature`, not
  a plain BIP-340 library: noble's `schnorr.verify` refused the ledger's
  signatures.

---

## 7. Local network (devnet)

- **Ports.** The local network uses ports 6300 (proof server), 8088
  (indexer) and 9944 (node). Two projects with the same Docker Compose
  network cannot run at the same time. `docker compose up` then fails
  **without a visible error**, and your tests can run on the network of the
  other project. Run `docker ps` before `make env-up`.
- **Use `set -o pipefail`** in scripts. Do not hide an exit code in a pipe.
- **Funding.** The genesis wallet (seed `00…01`) sends NIGHT to each test
  wallet. Each wallet then registers its NIGHT for DUST generation.
- **DUST grows slowly.** With 1,000 NIGHT, a wallet makes about 0.25 DUST in
  30 s. The registration fee is about 0.21 DUST. A first DUST coin of about
  0.45 DUST is not sufficient for a deploy.
  - Wait until each wallet has 2 DUST before the first deploy.
  - Give each test wallet 20,000 NIGHT (about 5 DUST in 30 s). A test run from
    a new chain otherwise runs out of DUST.
  - A long-running network hides this fault, because DUST accumulates. Test
    from a new chain (`make env-down`, `make env-up`) before you say that a
    flow works.
- **Make the funding script idempotent.** Do not send NIGHT to a wallet that
  has NIGHT. Do not register NIGHT that is registered.
- **Each test suite must deploy its own token**, because the token address
  changes with each deploy.
- Full devnet run time for midstream: about 28 minutes of tests, plus network
  start, DUST wait and funding (about 40 minutes in total).

## 7a. Public networks (Preview, Preprod) and Vercel

- **The Midnight Preprod endpoints are retired.** `indexer.preprod` and
  `rpc.preprod.midnight.network` stopped on 9 October 2026 (the indexer sends
  HTTP 410). Blockfrost serves Preprod and Mainnet, and each request needs a
  project token for that network (`?project_id=`). Preview endpoints are
  still from Midnight, with no token.
- **Blockfrost is shutting down.** On 12 December 2026, the Blockfrost
  dashboard said that its API stops on 15 December 2026 (Preview),
  30 December 2026 (Preprod) and 31 January 2027 (Mainnet). The notice speaks
  about Cardano projects, and the Midnight docs did not mention it on that
  date. They still named Blockfrost as the only public Midnight Preprod and
  Mainnet provider, and there was no public replacement. The Midnight Preview
  endpoints are not affected. Thus we did not deploy to Preprod: the Vercel
  Production site uses Midnight Preview for now. Before Mainnet, find the new
  provider (or run our own node and indexer), then change `src/config.ts`.
- **Demeter (demeter.run) is Cardano only.** Blockfrost suggests it, but it
  has no Midnight indexer or node.
- **A saved wallet state is correct only for the indexer that made it.**
  Blockfrost numbers its events differently from the Midnight indexer. After a
  change of indexer, delete `midnight-level-db/wallet-cache/` for that network.
- **Never put the Blockfrost token in a `VITE_*` value.** Vite writes it into
  the public bundle. The browser app uses the indexer of the wallet.
- **Preview can reset.** It started a new chain on 7 November 2026, and all
  contracts were deleted. Use Preprod for a demo that must stay.
- **Vercel cannot compile Compact.** Build on your machine and deploy with
  `vercel deploy --prebuilt`. The site must serve the keys of the same compile
  as the deployed contract, or all proofs fail.
- **Vercel size limit.** The CLI upload limit is 100 MB on Hobby and 1 GB on
  Pro. The midstream app is about 340 MB (proving keys 301 MB).
- **Key file names have no hash.** Set `must-revalidate` on the key path, so
  that a browser does not keep old keys after a new deploy.
- **The first wallet sync reads the full chain history.** The shielded part
  must look at each shielded event to find the coins of the wallet, so on a
  public network the first sync can take many minutes. The time increases
  with the activity on the chain. The browser wallets keep their state, so
  only their first start is slow. A script must keep the state too:
  `serializeState()` on each of the three wallet parts, then `restore()` on
  the next run. The state contains the secret keys, so encrypt it
  (`src/wallet-cache.ts`). After a chain reset, delete the saved state.
- **testkit `syncWallet` writes one log line for each wallet state**, before
  its throttle. A long sync writes hundreds of lines. Its `timeout` is the
  total time to a full sync, not the time between two states. Use our
  `syncWallet` in `src/wallet.ts`: it writes the progress one time each 10 s.

---

## 8. Testing

- **Have two levels of tests:**
  - Sim (in memory, `--skip-zk`, no Docker): a few seconds. Use it for all
    logic, edge cases and failure cases.
  - Devnet (Docker, real proofs): slow. Use it for real wallets, fees, races,
    proof time and the indexer.
- **Test each failure path.** For a note opening, change each field one at a
  time and make sure that each call fails.
- **Privacy test:** search the public data (decoded ledger, serialized
  contract state, transcripts, effects, serialized transactions) for each
  secret as bytes. Search a number as little-endian bytes without trailing
  zeros (the form of a ledger cell) and as big-endian bytes without leading
  zeros. Use large random amounts so that a match by chance is improbable.
  **Always add a control test** that finds a value that is public on purpose,
  and a planted value.
- **Race test:** prove two calls from the same state, hold them at a barrier,
  then submit both.
- **Log output:** `pino-pretty` loses the last log lines when Vitest exits.
  Print measurements with `console.log`.
- Use an environment flag (for example `PHASE3_ONLY=1`) to skip long devnet
  flows when you work on one part.
- In the result log of a failed call, print the full error chain. The useful
  message is often in the node log (`docker logs`), not in the client error.
- **Run the devnet tests with `make`, not with `yarn test:*:local`.** The
  yarn scripts do not compile the contracts. After a change to a `.compact`
  file, the old compiled output stays in `contracts/managed/`. Example: the
  token domain changed in the source, but the compiled token still made
  coins with the old domain. The mint succeeded, but the test calculated the
  color with the new domain, waited 5 minutes for a balance of 0, and then
  each `createVault` failed with "balanceTx rejected the transaction". A
  reset of the devnet does not fix this.

---

## 9. Privacy

- **What is always public:** the number of shielded outputs of a call, the
  time of each call, `now`, nullifiers, the circuit name (entry point), and
  each value that the contract writes to the ledger.
- **The anonymity set is the number of vaults in the contract.** One contract
  for each user gives no privacy. Use one contract for many users.
- **The caller is visible through the fee.** The wallet of the caller pays
  the DUST fee. The network path (IP address) to the node, the indexer and
  the proof server can also identify the caller.
- **The proof server gets all witnesses.** Use a local proof server.
- **An encrypted note in the ledger cannot be verified by the circuit.** The
  receiver must decrypt it, open the commitment, and check that the
  commitment is in the tree before it trusts it.
- **Make all ciphertexts the same size** (pad the plaintext), so that the size
  shows nothing.
- **Bind the ciphertext to the contract address** (AEAD associated data), so
  that it cannot be copied to a different contract.
- **In a sealed box for more than one receiver, authenticate the body with
  all key wraps.** Without this, a changed byte in one wrap did not stop the
  other receiver from decrypting.
- X25519 keys from the wallet seed give no forward secrecy. A stolen seed
  shows all past and future notes.

---

## 10. Way of working

- Write a plan in phases. Each phase has proof items and a gate.
- Record the evidence for each item (test name, transaction id, measurement)
  in a progress file.
- Measure before you decide. Many "facts" from older documents or other
  repositories did not hold for the current toolchain (for example, the coin
  operation limit).
- Do not trust a claim from a knowledge base or a reference repository that
  says "not measured here". Measure it.
- Use a Makefile as the entry point: `make help`, `make test-sim`,
  `make test`, `make env-up`, `make env-down`.

---

## 11. Open items to follow

| Item | Status | What to do when it changes |
|---|---|---|
| midnight-ledger#903 (gas estimate) | Open, not triaged | Upgrade, run the races without the retry, close midstream issue #1 |
| Caller identity or BIP-340 verify in Compact | Not available | Add payee cancel to the escrow vault |
| `HistoricMerkleTree` history growth | No limit | Add a prune circuit with a time limit if the state size becomes a problem |
| `Misc` events end to end | Not verified in midnight-js 5.0.0 | Measure the circuit cost again |
