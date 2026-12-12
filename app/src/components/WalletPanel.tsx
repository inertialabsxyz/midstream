// The wallet button in the header and its panel: the account, the fee
// balances (NIGHT and DUST), the shielded tokens, and the vault activity.
import { useState } from 'react';
import { useApp, useTokens } from '../app-state';
import { useShieldedBalances } from './balances';
import { Token } from './format';
import { TestTokenFaucet } from './TestTokenFaucet';
import { TokenEditor } from './TokenEditor';
import { AllActivity } from './VaultActivity';
import { Button, CopyButton, Mono, Notice, Spinner } from './ui';
import { dust, feeHint, night, useFunds } from './WalletFunds';
import { NETWORKS } from '../midnight/wallet';

export function WalletButton() {
  const { session } = useApp();
  const { funds, error } = useFunds(session.api);
  const [open, setOpen] = useState(false);
  const warn = error !== null || (funds !== null && feeHint(funds) !== null);
  return (
    <>
      <button
        className="flex items-center gap-2 rounded-xl border border-moss-300 bg-white px-3 py-1.5 text-sm hover:bg-moss-50"
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
      >
        <span className={`h-2 w-2 rounded-full ${warn ? 'bg-amber-500' : 'bg-emerald-500'}`} aria-hidden />
        <span className="font-medium">Wallet</span>
        {funds && <span className="hidden text-moss-500 sm:inline">{dust(funds.dust)} DUST</span>}
      </button>
      {open && <WalletPanel funds={funds} fundsError={error} onClose={() => setOpen(false)} />}
    </>
  );
}

function WalletPanel({ funds, fundsError, onClose }: { funds: ReturnType<typeof useFunds>['funds']; fundsError: string | null; onClose: () => void }) {
  const { session, vaults, refreshVaults, contractAddress } = useApp();
  const { fmt, info } = useTokens();
  const balances = useShieldedBalances();
  const [editing, setEditing] = useState<string | null>(null);
  const hint = funds ? feeHint(funds) : null;
  return (
    <div className="fixed inset-0 z-40" role="dialog" aria-modal="true" aria-label="Wallet">
      <div className="absolute inset-0 bg-moss-900/30" onClick={onClose} />
      <aside
        className="absolute inset-y-0 right-0 flex w-full max-w-md flex-col overflow-y-auto bg-white shadow-xl"
        onKeyDown={(e) => e.key === 'Escape' && onClose()}
      >
        <div className="flex items-center justify-between border-b border-moss-200 px-5 py-4">
          <h2 className="text-lg font-semibold">Wallet</h2>
          <Button variant="ghost" size="sm" autoFocus onClick={onClose}>
            Close
          </Button>
        </div>

        <div className="space-y-6 px-5 py-5">
          <section>
            <h3 className="mb-2 text-sm font-semibold text-moss-500">Account</h3>
            <p className="text-sm">{NETWORKS.find((n) => n.id === session.networkId)?.label ?? session.networkId}</p>
            <div className="mt-1 flex items-start gap-2">
              <Mono className="text-xs text-moss-600">{session.unshieldedAddress}</Mono>
              <CopyButton text={session.unshieldedAddress} />
            </div>
          </section>

          <section>
            <h3 className="mb-2 text-sm font-semibold text-moss-500">Fees</h3>
            {fundsError && <Notice kind="error">{fundsError}</Notice>}
            {funds && (
              <div className="grid grid-cols-2 gap-3">
                <div className="rounded-xl bg-moss-50 p-3">
                  <p className="text-xs text-moss-500">NIGHT</p>
                  <p className="text-lg font-semibold">{night(funds.night)}</p>
                </div>
                <div className="rounded-xl bg-moss-50 p-3">
                  <p className="text-xs text-moss-500">DUST (pays the fees)</p>
                  <p className="text-lg font-semibold">{dust(funds.dust)}</p>
                  <p className="text-xs text-moss-500">max {dust(funds.cap)}</p>
                </div>
              </div>
            )}
            {hint && (
              <div className="mt-3">
                <Notice kind="warn">{hint}</Notice>
              </div>
            )}
          </section>

          <section>
            <div className="mb-2 flex items-center justify-between">
              <h3 className="text-sm font-semibold text-moss-500">Shielded tokens</h3>
              <button className="text-sm text-brand-text hover:underline" onClick={() => void balances.reload()}>
                {balances.loading ? <Spinner /> : 'Reload'}
              </button>
            </div>
            {balances.error && <Notice kind="error">{balances.error}</Notice>}
            {balances.tokens?.length === 0 && <p className="text-sm text-moss-500">No shielded tokens.</p>}
            <ul className="divide-y divide-moss-100">
              {balances.tokens?.map((t) => (
                <li key={t.colorHex} className="flex items-center justify-between gap-3 py-2.5">
                  <Token colorHex={t.colorHex} showName />
                  <span className="flex items-center gap-3">
                    <span className="font-medium">{fmt(t.colorHex, t.balance)}</span>
                    <button className="text-xs text-brand-text hover:underline" onClick={() => setEditing(t.colorHex)}>
                      {info(t.colorHex) ? 'Edit' : 'Name'}
                    </button>
                  </span>
                </li>
              ))}
            </ul>
            <div className="mt-3">
              <TestTokenFaucet onMinted={() => void balances.reload()} />
            </div>
          </section>

          <section>
            <div className="mb-2 flex items-center justify-between">
              <h3 className="text-sm font-semibold text-moss-500">Vault activity</h3>
              <button className="text-sm text-brand-text hover:underline" onClick={() => void refreshVaults()}>
                {vaults.loading ? <Spinner /> : 'Reload'}
              </button>
            </div>
            {vaults.error && <Notice kind="error">{vaults.error}</Notice>}
            {vaults.list ? (
              <AllActivity vaults={vaults.list} />
            ) : (
              !vaults.error && (
                <p className="text-sm text-moss-500">
                  {!contractAddress ? 'Set the vault contract in Settings.' : 'Reading the vaults…'}
                </p>
              )
            )}
            <p className="mt-3 text-xs text-moss-500">
              Only the vault transactions of this app show here. Your wallet shows your other transactions.
            </p>
          </section>
        </div>
      </aside>
      <TokenEditor colorHex={editing} sample={balances.tokens?.find((t) => t.colorHex === editing)?.balance} onClose={() => setEditing(null)} />
    </div>
  );
}
