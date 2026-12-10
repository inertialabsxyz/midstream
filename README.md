# linear-pay

Timed vaults on Midnight. A depositor locks tokens for a payee. The amount
that the payee can get increases linearly from a start time to an end time.

Two contracts:

| Contract | Token | Data |
|---|---|---|
| `contracts/vaults.compact` (NIGHT vault) | NIGHT (unshielded) | Public: the amounts, times and addresses of each vault |
| `contracts/private-vaults.compact` (private vault) | Any shielded token | Private: see below |

`contracts/demo-token.compact` is a shielded test token for the private vault
tests. Any user can mint it.

## Requirements

- Node.js 22 or later, and Yarn.
- The Compact compiler 0.36.1 (`compact`).
- Docker, for the devnet tests (node, indexer and proof server, see
  `compose.yml`).

## Commands

Type `make help` to show all targets.

| Command | What it does |
|---|---|
| `make install` | Install the dependencies |
| `make test-sim` | All tests in memory (no Docker, some seconds) |
| `make test` | Start the local network, fund the test wallets, run all devnet tests, stop the network (about 40 minutes) |
| `make env-up`, `make env-down` | Start or stop the local network |
| `make test-local` | All devnet tests on a network that runs now |

## Browser UI

`ui/` is a browser DApp for the three contracts (React, Vite, Lace wallet).
See `ui/README.md`.

| Command | What it does |
|---|---|
| `make ui-dev` | Start the UI dev server on http://localhost:5173 |
| `make ui-build` | Build the static site in `ui/dist` |
| `make proof-up`, `make proof-down` | Start or stop only the proof server |

`app/` is the customer app: private vaults only, for payers and payees. See
`app/README.md`.

| Command | What it does |
|---|---|
| `make app-dev` | Start the customer app dev server on http://localhost:5174 |
| `make app-build` | Build the static site in `app/dist` |

## Private vault

A vault is a **note**: the coin that holds the funds, the amounts, the times,
the keys of the two parties, and two random values (`rho`, `salt`). The
contract stores only:

- the note commitments, in a Merkle tree with history (`notes`);
- the nullifiers of the spent notes (`nullifiers`);
- one sealed copy of the first note of each vault (`inbox`).

The coin, the amounts, the times and the keys of the parties are not on chain.
Knowledge of the note opening is the authorization: the depositor and the
payee can claim or cancel. A claim pays what is due to the payee and makes a
new note with the change coin. A cancel pays what is due to the payee and the
rest to the depositor.

The DApp code:

| File | What it does |
|---|---|
| `contracts/private-vaults-delivery.ts` | Payment address (`pvault1…`), X25519 keys from the wallet seed, the sealed note (603 bytes, for the payee and the depositor), inbox scan |
| `contracts/private-vaults-tracking.ts` | The next note after a claim, from public data only |
| `src/private-vault-scan.ts` | Finds the vaults of a party from the chain only, and follows each to its current note |
| `src/coin-index.ts` | The Merkle tree index (`mt_index`) of a vault coin |

The payee does not have to be online when the vault is created. Neither party
sends a message to the other after that.

### Private vault commands

| Command | What it does |
|---|---|
| `make compile-private` | Compile the private vault with proving keys |
| `make test-private-sim` | The private vault tests in memory (no Docker) |
| `make test-private-local` | The devnet flows: create, claim, cancel, delivery, note tracking, races (network up, wallets funded) |
| `make test-privacy-local` | The devnet privacy proof (network up, wallets funded) |

To run the devnet tests on a network that is not running:

```sh
make env-up
make wait-dust fund-wallets
make test-private-local test-privacy-local
make env-down
```

### Documents

- `docs/private-vault/DESIGN.md`: the design, with process and swimlane
  diagrams, and a checklist for the verification.
- `docs/private-vault/THREAT-MODEL.md`: what is public, the limits of the
  privacy, and what each party learns about the other.
- `docs/private-vault/PROGRESS.md`: the evidence (tests, measurements,
  transaction ids) for each phase.

### Known limits

- Two calls made from the same contract state can conflict because of the
  ledger gas estimate (midnight-ledger#903, issue #1). The DApp builds the
  call again from the new state and submits it one more time.
- The history of `notes` grows by one root (about 100 bytes) for each note.
  It is not reset (decision 7.4).
- The privacy depends on the number of vaults in the contract (see the threat
  model).
- A claim or a cancel must use a time (`now`) in the 600 s before the block
  time. A transaction that waits longer for a block fails: make it again. A
  depositor can move a cancel back by up to 599 s.
