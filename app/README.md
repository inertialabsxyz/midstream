# midstream customer app

The customer app for the private vault (`contracts/private-vaults.compact`).
It is for payers and payees. It has only the private vault. The developer UI
for all three contracts is in `ui/`.

## What the user can do

| Page | Use |
|---|---|
| **Vaults** | See all the vaults of the user: as payee, as payer, or both. Each vault shows the amount, the token, the period, the status and an estimate of the amount that is due now. The payee can take what is due. The payer and the payee can stop the vault. |
| **New vault** | The payer locks a shielded token for a payee. The token list shows the shielded tokens in the wallet. The period has presets (1 week to 1 year) or a date. |
| **Get paid** | The payee copies the payment address and gives it to the payer. This page does not need a contract address. |
| **Settings** | The contract address (one for each network), the recovery key (download and restore), the proof mode, and the connection data. |

The two ways to start:

1. **The payee starts.** The payee opens **Get paid** and sends the payment
   address to the payer. The payer opens **New vault** and pastes it.
2. **The payer starts.** The payer asks the payee for the payment address,
   then makes the vault. The vault shows in **Vaults** for both parties.

## Run it

```
make env-up            # local devnet (or set the wallet to Preview)
make app-dev           # http://localhost:5174
```

`make app-dev` compiles the private vault contract with its keys first. The
app serves only the files of the private vault: `public/private-vaults` is a
link to `contracts/managed/private-vaults`. The built site is about 340 MB,
because the proving keys are 301 MB.

Then:

1. Connect the wallet (Lace or 1AM). The wallet and the app must use the same
   network.
2. Make a passphrase. The browser keeps the note key of the user in an
   encrypted store (IndexedDB). This store is separate from the store of `ui/`.
3. Download the recovery key (Settings).
4. In Settings, type the address of the private vault contract. To deploy one,
   use the developer UI (`make ui-dev`, tab "Private vault").
5. In Settings, add the tokens that you accept as a payee (their token
   colors). A vault in which you are the payee shows only if it holds one of
   them. Anyone can make a token and a vault for you, so add only tokens that
   you know (docs/AUDIT.md, LP-03).

An operator can set the contract address and the accepted tokens at build
time with `VITE_CONTRACT_ADDRESS` and `VITE_ACCEPTED_TOKENS` (see
`.env.example`). The user can still change them.

## Notes

- **"Due now" is an estimate.** The app calculates it with the clock of the
  computer. The contract uses the time that the claim gives, which is a
  little before the block time (`nowSeconds`, 30 s before the clock).
- **Token names.** A shielded token has no name and no decimals on chain:
  only a color (a 32-byte hash). The app shows amounts in the smallest unit,
  and names a token by the start of its color.
- **A stopped vault.** After a cancel, the app does not know the amount that
  the payee got, because the cancel transaction does not show it. The card
  shows "Stopped" without the amounts.
- **The recovery key** finds the vaults. Without it (and without the browser
  data), the user cannot find the vaults again, and the tokens stay locked.
  It does not give access to the tokens.
- **The payment address** depends on the wallet account and the recovery key.
  It does not depend on the contract.

## Code

| Path | Content |
|---|---|
| `src/App.tsx` | Welcome, passphrase, and the shell with the navigation |
| `src/app-state.tsx` | The session, the note key, the contract address and the vault list |
| `src/pages/` | Vaults, New vault, Get paid, Settings |
| `src/midnight/vault-view.ts` | The vault list for the pages: roles, status, due now, cancel split |
| `src/midnight/settings.ts` | The settings in localStorage |
| `src/midnight/` (other files) | Copies of the `ui/src/midnight/` modules, private vault only |
