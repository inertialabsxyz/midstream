# midstream customer app

The customer app for the private vault (`contracts/private-vaults.compact`).
It is for payers and payees. It has only the private vault. The developer UI
for all three contracts is in `ui/`.

## What the user can do

| Page | Use |
|---|---|
| **Vaults** | See all the vaults of the user: as payee, as payer, or both. Each vault shows the amount, the token, the period, the status and an estimate of the amount that is due now. The payee can take what is due. The payer and the payee can stop the vault. **Activity** on each card shows the create, the claims and the stop, with amounts and dates. A vault shows its name, and **Rename** gives it a name that only the user sees. The payer's vaults of one group show together, with the total. |
| **New vault** | The payer locks a shielded token for a payee, with an optional name (for example "Rent, March") that the payee also sees. **Add another payee** makes a group: one vault for each payee (max 10), with the same token, period and name, and one transaction for each payee. The token list shows the shielded tokens in the wallet. The period has presets (1 hour to 1 year), a custom length (a number of minutes, hours, days, weeks or months) or an end date. |
| **Get paid** | The payee shares a link (`<app URL>#pay/<address>`): a Share button (the system share sheet, where the browser has one), Copy link, and a QR code of the link. The address shows in short form, with the full form on request. This page does not need a contract address. |
| **Wallet** (header button) | NIGHT and DUST (with hints when fees cannot be paid), the shielded tokens with their names, and the vault activity of all vaults. |
| **Settings** | The contract address (one for each network), the token names, the recovery key (download and restore), the proof mode, and the connection data. |

The two ways to start:

1. **The payee starts.** The payee opens **Get paid** and sends the link (or
   shows the QR code). The link opens the app for the payer. After the payer
   connects and unlocks, **New vault** opens with the payee filled in. The
   app keeps the link for the browser tab until the vault is made, also if
   the payer must set the contract first. The address is after `#`, so the
   server of the app does not see it. New vault refuses the user's own
   address.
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
2. Make a passphrase. It makes the note key of the user, and it protects the
   encrypted store (IndexedDB) of this browser. This store is separate from
   the store of `ui/`. In another browser, the same wallet and passphrase give
   the same key.
3. Optional: download the recovery key file (Settings).
4. In Settings, type the address of the private vault contract. To deploy one,
   use the developer UI (`make ui-dev`, tab "Private vault").
5. In Settings, add the tokens that you accept as a payee (their token
   colors). A vault in which you are the payee shows only if it holds one of
   them. Anyone can make a token and a vault for you, so add only tokens that
   you know (docs/AUDIT.md, LP-03).

An operator can set the contract address and the accepted tokens at build
time with `VITE_CONTRACT_ADDRESS` and `VITE_ACCEPTED_TOKENS` (see
`.env.example`). The user can still change them.
An operator can also give default token names with `VITE_TOKEN_LIST`.

## Notes

- **"Due now" is an estimate.** The app calculates it with the clock of the
  computer. The contract uses the time that the claim gives, which is a
  little before the block time (`nowSeconds`, 30 s before the clock).
- **Token names.** A shielded token has no name and no decimals on chain:
  only a color (a 32-byte hash). The user gives each token a name, a symbol
  and decimals (Settings, the New vault page or the wallet panel). The names
  are in localStorage, one list for each network, over the optional operator
  list `VITE_TOKEN_LIST`. A token without a name shows as "Token 4f9a1c", in
  the smallest unit. The decimals change only the display and the input: the
  amounts on chain are whole numbers in the smallest unit.
- **Updates.** While the tab is visible, the app reads NIGHT and DUST every
  10 s, the shielded balances every 15 s (when a page or the wallet panel
  shows them), and the vaults every 30 s. A hidden tab does not read. When
  the tab becomes visible again, the app reads at once. A read by the timer
  does not show a spinner. **Refresh** and **Reload** still read at once.
- **Vault names.** The name from New vault is in the sealed note (format
  `0x03`), so it is encrypted and only the payer and the payee can read it.
  It has a maximum of 63 bytes (UTF-8), and no control characters. The app
  always writes format `0x03`, also with no name, so that the blob size does
  not show if a vault has a name. The payer writes the name: the payee sees
  it as "Name from the payer", together with the payer's key. A vault of an
  earlier app version has no name.
- **Several payees.** There is no group on the chain: each payee gets a
  normal vault, and sees only their own vault. The app makes the vaults one
  after the other. Before each next vault, it waits (max 2 minutes) until
  the wallet shows enough of the token: the change of the last transaction
  must arrive first. If a transaction fails, the vaults that are made stay.
  The form keeps the payees that are left, and a new try gives them the same
  start and end. The Vaults page groups the payer's vaults that have the same
  name, token, start and end.
- **Labels.** **Rename** on a vault card sets the user's own name for the
  vault. It replaces the vault name on this browser only, and it is not on
  the chain. Labels can be private, so they are in the encrypted private
  state store (not in localStorage). A user who opens the app in a different
  browser does not see them.
- **Vault activity.** The wallet API cannot give it (`getTxHistory` gives
  only hashes, and Lace does not implement it). The scan reads the vault
  calls from the indexer with the block times, and calculates the amounts
  from the notes. A stop shows the amount to the payee and the refund to the
  payer: the scan calculates them from the time argument of the cancel.
- **The note key** finds the vaults. It comes from the passphrase and the
  wallet's coin public key (Argon2id, 64 MiB, 3 passes:
  `contracts/note-key-passphrase.ts`). The same wallet and passphrase give
  the same key in any browser. Risk: the coin public key is not secret, so
  anyone can guess passphrases offline. A correct guess shows the vaults of
  the user and lets the attacker stop them, but it does not give the tokens.
  Thus the app requires a strong passphrase.
- **Older keys.** A browser of an earlier version has a random key. The app
  keeps it as an extra key and scans with all keys. The passphrase cannot
  make this key again, so the app asks the user to download the file. A
  restored file adds its keys. It does not replace the passphrase key.
- **Not from a wallet signature.** A Midnight wallet signs with random data,
  so a signature cannot make the same key two times
  (`docs/MIDNIGHT-LESSONS.md` §6a).
- **The payment address** depends on the wallet account and the passphrase
  key. It does not depend on the contract.

## Code

| Path | Content |
|---|---|
| `src/App.tsx` | Welcome, passphrase, and the shell with the navigation |
| `src/app-state.tsx` | The session, the note key, the contract address and the vault list |
| `src/pages/` | Vaults, New vault, Get paid, Settings |
| `src/midnight/vault-view.ts` | The vault list for the pages: roles, status, due now, cancel split |
| `src/midnight/settings.ts` | The settings in localStorage |
| `src/midnight/tokens.ts` | Token names, decimal format and input |
| `src/midnight/vault-group.ts` | Several payees: make the vaults of a group, and group them in the list |
| `src/midnight/vault-labels.ts` | The user's own names for vaults (encrypted store) |
| `src/midnight/pay-link.ts` | The payment link: make, read, keep for the tab |
| `src/theme.ts`, `src/index.css` | The palette (from the logo green #ACF80B: a cool gray "moss" scale and the brand roles), light theme (ink and lime, #F3F5F3) and dark theme (slate, #121416): system, light or dark, in localStorage |
| `src/components/Brand.tsx` | The logo (light theme: `public/midstream-icon-light.svg`, ink; dark theme: `public/midstream-icon-dark-midstream-icon-dark.svg`, green), the word mark (Outfit Medium, `@fontsource/outfit`, no font server) and the theme button |
| `src/components/QrCode.tsx` | QR code as SVG (`qrcode-generator`) |
| `src/components/WalletPanel.tsx` | The wallet button and panel |
| `src/components/VaultActivity.tsx` | The activity of one vault, and of all vaults |
| `src/components/TokenEditor.tsx` | The dialog to name a token |
| `src/midnight/` (other files) | Copies of the `ui/src/midnight/` modules, private vault only |
