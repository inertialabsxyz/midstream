# midstream

Timed vaults on Midnight. A depositor locks tokens for a payee. The amount
that the payee can get increases linearly from a start time to an end time.

## Try it

The customer app runs at **https://midstream.inertialabs.xyz**. It uses the
private vault on **Midnight Preview** (test tokens only).

1. Install the **1AM** wallet (we tested the app with 1AM; Lace also
   connects) and set it to the Preview network. Get test NIGHT from the
   faucet (https://midnight-tmnight-preview.nethermind.dev/). The wallet
   must have DUST for the fees.
2. Open the app, connect the wallet and make a passphrase.
3. Click **Get test tokens** to mint the demo token.
4. Make a vault in **New vault**, or share your link from **Get paid**.

| Network | Contract | Address |
|---|---|---|
| Preview | Private vault | `8192f89440f360176b0f13b01e46e812c19dc8e0e8d0a568a3d360f506e32823` |
| Preview | Demo token | `5cba5dd6991fcd0e397485d48dace5921f2aa293d40458b268338e48c4c47d15` |

The deploy data (transaction, block, commit, verifier key hashes) is in
`deployments/preview.json` and `deployments/preview-token.json`.

## Contracts

| Contract | Token | Data |
|---|---|---|
| `contracts/vaults.compact` (NIGHT vault) | NIGHT (unshielded) | Public: the amounts, times and addresses of each vault |
| `contracts/private-vaults.compact` (private vault) | Any shielded token | Private: see below |

`contracts/demo-token.compact` is a shielded test token for the private vault
tests and the **Get test tokens** button. Any user can mint it, so it is for
the test networks only.

## Requirements

- Node.js 22 or later, and Yarn.
- The Compact compiler 0.36.1 (`compact`).
- Docker, for the devnet tests (node, indexer and proof server, see
  `compose.yml`).
- A Midnight wallet for the UI and the app: 1AM (tested) or Lace.
- The Vercel CLI, only to deploy the app.

## Commands

Type `make help` to show all targets.

| Command | What it does |
|---|---|
| `make install` | Install the dependencies |
| `make compile`, `make compile-fast` | Compile all contracts with or without the proving keys |
| `make clean` | Delete the compile output |
| `make test-sim` | All tests in memory (no Docker, some seconds) |
| `make test` | Start the local network, fund the test wallets, run all devnet tests, stop the network (about 40 minutes) |
| `make env-up`, `make env-down` | Start or stop the local network |
| `make wait-dust`, `make fund-wallets` | Wait for DUST, then fund the test wallets (local network) |
| `make fund-lace ADDR=mn_addr_undeployed1…` | Send NIGHT to a browser wallet (local network) |
| `make test-local` | All devnet tests on a network that runs now |
| `make test-token-local` | The demo token devnet tests (network up, wallets funded) |

## Browser UI

`ui/` is the developer DApp for the three contracts (React, Vite, Midnight
wallet). See `ui/README.md`.

| Command | What it does |
|---|---|
| `make ui-dev` | Start the UI dev server on http://localhost:5173 |
| `make ui-build` | Build the static site in `ui/dist` |
| `make proof-up`, `make proof-down` | Start or stop only the proof server |

## Customer app

`app/` is the customer app: private vaults only, for payers and payees. It is
live at https://midstream.inertialabs.xyz. See `app/README.md`.

| Command | What it does |
|---|---|
| `make app-dev` | Start the customer app dev server on http://localhost:5174 |
| `make app-build` | Build the static site in `app/dist` |
| `make app-deploy` | Build here and deploy to a Vercel Preview deployment |
| `make app-deploy-prod` | Build here and deploy to Vercel Production (all changes must be committed) |

Vercel cannot compile Compact. Thus the build runs on your computer, and
`vercel deploy --prebuilt` sends the output. The site serves the proving keys,
so they must come from the same compile as the deployed contracts. The site is
about 360 MB, so the Vercel project must be on the Pro plan. The first time,
run `vercel link` from the root of the repository. The `VITE_*` values come
from the Vercel project environment, and they are public in the bundle.

## Deploy the contracts

| Command | What it does |
|---|---|
| `make deploy-contract NETWORK=…` | Deploy the private vault (`preview`, `preprod`, `mainnet` or `local`) |
| `make deploy-token NETWORK=…` | Deploy the demo token (`preview`, `preprod` or `local`, not Mainnet) |

`make deploy-contract-preview` and `make deploy-token-preview` are short
forms. A deploy reads `.env.<network>` (see `.env.<network>.example`), needs
the local proof server (`make proof-up`), and writes
`deployments/<network>.json`. A Mainnet deploy also needs `CONFIRM=yes` and no
uncommitted changes.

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
| `contracts/private-vaults-delivery.ts` | Payment address (`pvault1…`), X25519 keys, the sealed note for the payee and the depositor (603 bytes, or 667 bytes with a vault name: the app always writes the name format), inbox scan |
| `contracts/note-key-passphrase.ts` | The note key from the passphrase and the wallet's coin public key (Argon2id) |
| `contracts/private-vaults-witnesses.ts` | The witnesses of the private vault circuits |
| `contracts/private-vaults-tracking.ts` | The next note after a claim, from public data only |
| `src/private-vault-scan.ts` | Finds the vaults of a party from the chain only, and follows each to its current note |
| `src/coin-index.ts` | The Merkle tree index (`mt_index`) of a vault coin |
| `src/config.ts` | The network endpoints |
| `src/wallet-cache.ts` | An encrypted cache of the synced wallet state, so that the next run syncs only the new blocks |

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

### Known limits

- The contracts are not ready for Mainnet. They run on Preview only, with
  test tokens.
- Two calls made from the same contract state can conflict because of the
  ledger gas estimate (midnight-ledger#903, issue #1). The DApp builds the
  call again from the new state and submits it one more time.
- The history of `notes` grows by one root (about 100 bytes) for each note.
  It is not reset.
- The privacy depends on the number of vaults in the contract (see
  `DESIGN.md`, section 4).
- A claim or a cancel must use a time (`now`) in the 600 s before the block
  time. A transaction that waits longer for a block fails: make it again. A
  depositor can move a cancel back by up to 599 s.
- The note key comes from the passphrase and the coin public key, and the
  coin public key is not secret. Thus an attacker can guess passphrases
  offline. A correct guess shows the vaults of the user and lets the attacker
  cancel them, but the attacker does not get the tokens. The app requires a
  strong passphrase.
- Preprod and Mainnet use Blockfrost for the indexer and the node, and
  Blockfrost stops on 2026-12-30 (Preprod) and 2027-01-31 (Mainnet). For this
  reason the live app uses Preview.
