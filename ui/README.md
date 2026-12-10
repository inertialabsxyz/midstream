# linear-pay UI

The browser DApp for the linear-pay contracts: React 19, Vite 8 and
Tailwind 4. A Midnight wallet (Lace, DApp Connector API 4.x) balances, signs
and submits each transaction. The site is static: it has no server code.

| Tab | Contract | What you can do |
|---|---|---|
| NIGHT vault | `contracts/vaults.compact` | Deploy or open, create a vault, see all vaults, claim, cancel your vaults |
| Private vault | `contracts/private-vaults.compact` | Note key and payment address, create a vault, find your vaults from the chain, claim, cancel |
| Demo token | `contracts/demo-token.compact` | Deploy or open, mint to your wallet, see your shielded balances |

## Requirements

- The full compile of the contracts, with the proving keys (`make compile`).
  The UI serves `contracts/managed/` as static files.
- Chrome with the Lace extension. The wallet must have DUST on the network
  that you use.
- A proof server on your computer. Lace sends proofs to the proof server in
  its settings (`http://localhost:6300`). `make proof-up` starts one. The
  proof inputs include private data: do not use a public proof server.

## Run

From the root of the repository:

```sh
make env-up        # local devnet (node, indexer, proof server)
make ui-dev        # http://localhost:5173
```

Choose the network in the Connect card. It must be the network that is set
in Lace, or Lace refuses the connection with "Network ID mismatch". The UI
remembers the last network. `VITE_NETWORK_ID` (see `.env.example`) sets the
first choice.

`make ui-build` makes the static site in `ui/dist` (about 385 MB, because of
the proving keys).

## First use

1. Connect the wallet. Choose who makes the proofs: the wallet, or a local
   proof server.
2. Type a passphrase. It encrypts the private state store of this wallet
   account in this browser (IndexedDB). There is no recovery.
3. Private vault: make a note key and **download the backup**. The browser
   does not get this key from the wallet. Without the key or the backup, you
   cannot find your vaults, and their funds stay locked.

## Where the code is

| File | What it does |
|---|---|
| `src/midnight/wallet.ts` | Finds the wallets in `window.midnight` and connects |
| `src/midnight/providers.ts` | The midnight-js providers for the browser |
| `src/midnight/private-state.ts` | The encrypted private state store, with a passphrase check |
| `src/midnight/note-key.ts` | The X25519 note key of the private vault, and its backup |
| `src/midnight/*-api.ts` | The contract calls (the same calls as the Node tests) |
| `src/components/` | The React components |

The UI uses the shared code in `contracts/` and `src/private-vault-scan.ts`.
That code must not import Node.js modules.

## Differences from the Node tests

- **Note key.** The Node tests make the X25519 key from the wallet seed. The
  browser makes a random key and keeps it in the private state store.
- **Payment address.** The browser gives and requires the long form
  (100 bytes), with the Zswap encryption key of the payee.
- **Sealed note.** The browser writes format `0x02`: the note and the Zswap
  encryption keys of both parties. Thus both parties can claim and cancel.
  For a vault with format `0x01`, the UI disables a call that pays the other
  party. See `docs/private-vault/DESIGN.md`, section 7.

## Not tested yet

The checks with no wallet passed in Chrome (dev server and production build):
the WASM loads, the note seals and opens, the private state store opens and
refuses an incorrect passphrase, and the ZK files are served. The flows with
Lace (connect, deploy, calls) are not tested yet.
