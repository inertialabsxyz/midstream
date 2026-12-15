// All the vaults of the user: as payee, as depositor, or both.
//
// "Due now" is an estimate from the clock of this computer. The contract
// uses the time that the claim gives (a little before the block time), so the
// amount that a claim pays can be a little different.
import { useEffect, useMemo, useState } from 'react';
import { useApp, useTokens } from '../app-state';
import { date, dateTime, duration, relative, shortKey, Token } from '../components/format';
import { TestTokenFaucet } from '../components/TestTokenFaucet';
import { VaultActivity } from '../components/VaultActivity';
import { PrivacyNote, PrivateMark } from '../components/Privacy';
import { useRateText } from './NewVaultPage';
import { txSteps, useTask } from '../components/task';
import { Badge, Button, Card, Field, Input, Modal, Notice, PageTitle, Row } from '../components/ui';
import { VAULT_NAME_MAX } from '../../../contracts/private-vaults-delivery.js';
import { cancel, claim, missingZswapKey } from '../midnight/private-vault-api';
import { groupVaults } from '../midnight/vault-group';
import { ProofDestinationNotice } from '../components/ProofDestination';
import {
  cancelSplit,
  dueNow,
  nowClock,
  releasedNow,
  statusAt,
  type Status,
  type VaultView,
  vaultTitle,
} from '../midnight/vault-view';

type Filter = 'all' | 'receiving' | 'paying' | 'closed';

/** The clock, updated every `ms`, for the estimates. */
function useNow(ms = 5_000): bigint {
  const [now, setNow] = useState(nowClock);
  useEffect(() => {
    const t = setInterval(() => setNow(nowClock()), ms);
    return () => clearInterval(t);
  }, [ms]);
  return now;
}

export function VaultsPage({ onNew, onReceive }: { onNew: () => void; onReceive: () => void }) {
  const { vaults, refreshVaults } = useApp();
  const [filter, setFilter] = useState<Filter>('all');
  const now = useNow();
  const list = vaults.list ?? [];

  const counts = useMemo(
    () => ({
      all: list.length,
      receiving: list.filter((v) => v.open && v.role !== 'depositor').length,
      paying: list.filter((v) => v.open && v.role !== 'payee').length,
      closed: list.filter((v) => !v.open).length,
    }),
    [list],
  );
  const shown = list.filter((v) =>
    filter === 'all' ? true : filter === 'closed' ? !v.open : filter === 'receiving' ? v.open && v.role !== 'depositor' : v.open && v.role !== 'payee',
  );

  return (
    <>
      <PageTitle
        title="Your private vaults"
        subtitle="Confidential payments that release over time. Only you and the other party can see the amounts, the parties and the dates."
        actions={
          <div className="flex gap-2">
            <Button variant="secondary" busy={vaults.loading} onClick={() => void refreshVaults()}>
              Refresh
            </Button>
            <Button onClick={onNew}>New vault</Button>
          </div>
        }
      />
      <PrivacyNote />
      {vaults.error && (
        <Notice kind="error" title="Could not read the vaults">
          {vaults.error}
        </Notice>
      )}
      {vaults.list === null && vaults.loading && <LoadingCards />}
      {vaults.list !== null && list.length === 0 && <EmptyState onNew={onNew} onReceive={onReceive} />}
      {list.length > 0 && (
        <>
          <div className="mb-4 flex flex-wrap gap-2" role="tablist">
            {(
              [
                ['all', 'All'],
                ['receiving', 'Receiving'],
                ['paying', 'Paying'],
                ['closed', 'Closed'],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                role="tab"
                aria-selected={filter === id}
                className={`rounded-full border px-3.5 py-1.5 text-sm font-medium ${filter === id ? 'border-brand bg-brand text-brand-ink' : 'border-moss-300 bg-white text-moss-700 hover:bg-moss-50'}`}
                onClick={() => setFilter(id)}
              >
                {label} <span className="opacity-70">{counts[id]}</span>
              </button>
            ))}
          </div>
          <div className="grid gap-4 md:grid-cols-2">
            {groupVaults(shown).map((item) =>
              item.kind === 'vault' ? (
                <VaultCard key={item.v.id} v={item.v} now={now} />
              ) : (
                <GroupBox key={item.key} name={item.name} vaults={item.vaults} now={now} />
              ),
            )}
          </div>
          {shown.length === 0 && <p className="text-moss-500">No vaults in this list.</p>}
        </>
      )}
    </>
  );
}

/** The payer's vaults that one form made for several payees (same name, token, start and end). */
function GroupBox({ name, vaults, now }: { name: string; vaults: VaultView[]; now: bigint }) {
  const { fmtWithSymbol } = useTokens();
  const [open, setOpen] = useState(true);
  const first = vaults[0]!;
  const total = vaults.reduce((a, v) => a + v.total, 0n);
  const taken = vaults.reduce((a, v) => a + v.claimed, 0n);
  const active = vaults.filter((v) => v.open).length;
  return (
    <section className="rounded-2xl border border-moss-200 bg-moss-50/60 p-4 md:col-span-2" aria-label={`Group ${name}`}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="flex items-center gap-1.5 text-sm text-moss-500">
            <PrivateMark /> You pay · group of {vaults.length} payees
          </p>
          <p className="break-words text-lg font-semibold">{name}</p>
          <p className="text-sm text-moss-600">
            {fmtWithSymbol(first.colorHex, total)} in total · taken {fmtWithSymbol(first.colorHex, taken)} · {active} of {vaults.length}{' '}
            open · {first.end - first.start < 2n * 86_400n ? `${dateTime(first.start)} → ${dateTime(first.end)}` : `${date(first.start)} → ${date(first.end)}`}
          </p>
        </div>
        <button className="text-sm text-brand-text hover:underline" aria-expanded={open} onClick={() => setOpen((x) => !x)}>
          {open ? 'Hide the vaults' : 'Show the vaults'}
        </button>
      </div>
      {open && (
        <div className="mt-4 grid gap-4 md:grid-cols-2">
          {vaults.map((v) => (
            <VaultCard key={v.id} v={v} now={now} />
          ))}
        </div>
      )}
    </section>
  );
}

function LoadingCards() {
  return (
    <div className="grid gap-4 md:grid-cols-2" aria-label="Loading the vaults">
      {[0, 1].map((i) => (
        <div key={i} className="h-56 animate-pulse rounded-2xl border border-moss-200 bg-white" />
      ))}
    </div>
  );
}

function EmptyState({ onNew, onReceive }: { onNew: () => void; onReceive: () => void }) {
  return (
    <div className="grid gap-4 md:grid-cols-2">
      <Card>
        <h2 className="text-lg font-semibold">Pay someone privately over time</h2>
        <p className="mt-1 text-moss-600">
          Lock shielded tokens in a private vault. They release to the payee steadily until the end date. Only you and the payee
          can see the payment.
        </p>
        <Button className="mt-4" onClick={onNew}>
          Make a private vault
        </Button>
      </Card>
      <Card>
        <h2 className="text-lg font-semibold">Get paid privately</h2>
        <p className="mt-1 text-moss-600">
          Give your payment address to the payer. Their private vault shows here when they make it. Only you and the payer can see it.
        </p>
        <Button variant="secondary" className="mt-4" onClick={onReceive}>
          Show my payment address
        </Button>
      </Card>
      {/* Only on a test network with a test token (VITE_TEST_TOKEN_ADDRESS); else it shows nothing. */}
      <div className="md:col-span-2">
        <TestTokenFaucet />
      </div>
    </div>
  );
}

const STATUS: Record<Status, { label: string; tone: 'brand' | 'sky' | 'amber' | 'neutral' | 'rose' | 'emerald' }> = {
  scheduled: { label: 'Not started', tone: 'sky' },
  active: { label: 'Releasing', tone: 'brand' },
  ended: { label: 'Fully released', tone: 'amber' },
  complete: { label: 'Paid out', tone: 'emerald' },
  cancelled: { label: 'Stopped', tone: 'neutral' },
  unreadable: { label: 'Cannot read', tone: 'rose' },
};

function roleText(v: VaultView): string {
  if (v.role === 'both') return 'To yourself';
  return v.role === 'payee' ? `From ${shortKey(v.counterparty)}` : `To ${shortKey(v.counterparty)}`;
}

function VaultCard({ v, now }: { v: VaultView; now: bigint }) {
  const { session, contractProviders, refreshVaults, labels } = useApp();
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const title = vaultTitle(v, labels);
  const task = useTask();
  const status = statusAt(v, now);
  const unreadable = status === 'unreadable';
  const released = releasedNow(v, now);
  const due = dueNow(v, now);
  const claimed = v.claimed;
  const { fmt, fmtWithSymbol } = useTokens();
  const rateText = useRateText();
  const [showActivity, setShowActivity] = useState(false);
  const money = (x: bigint) => fmtWithSymbol(v.colorHex, x);
  const pct = (x: bigint) => (v.total === 0n ? 0 : Number((x * 10_000n) / v.total) / 100);
  const isPayee = v.role !== 'depositor';
  // Only a payee who is not also the payer needs the stop warning.
  const payeeOnly = v.role === 'payee';
  const blocked = (c: 'claim' | 'cancel') => missingZswapKey(session, v.chain, c);

  const doClaim = () =>
    task.run(txSteps, async (progress) => {
      const { providers, address } = await contractProviders();
      await claim(session, providers, address, v.chain, progress);
      progress('Done. Updating your vaults…');
      await refreshVaults();
      return `Claimed. The shielded tokens are on the way to your wallet.`;
    });
  const doCancel = () => {
    setConfirmCancel(false);
    return task.run(txSteps, async (progress) => {
      const { providers, address } = await contractProviders();
      await cancel(session, providers, address, v.chain, progress);
      progress('Done. Updating your vaults…');
      await refreshVaults();
      return 'The vault is stopped. The shielded tokens are on the way to the wallets.';
    });
  };

  return (
    <Card className="flex flex-col gap-4">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="flex items-center gap-1.5 text-sm text-moss-500">
            <PrivateMark /> {v.role === 'depositor' ? 'You pay' : v.role === 'payee' ? 'You receive' : 'Vault'}
          </p>
          {title ? (
            <>
              <p className="break-words font-medium">{title}</p>
              <p className="text-sm text-moss-600">{roleText(v)}</p>
            </>
          ) : (
            <p className="font-medium">{roleText(v)}</p>
          )}
        </div>
        <Badge tone={STATUS[status].tone}>{STATUS[status].label}</Badge>
      </div>

      <div>
        <p className="text-2xl font-semibold tracking-tight">
          {payeeOnly && v.open && <span className="mr-1.5 text-base font-normal text-moss-600">Up to</span>}
          {fmt(v.colorHex, v.total)}
        </p>
        <p className="text-sm text-moss-600">
          <Token colorHex={v.colorHex} /> · {rateText(v.colorHex, v.total, v.start, v.end)}
        </p>
        {payeeOnly && v.open && (
          <p className="mt-2 text-sm text-moss-600">The payer can stop this vault at any time. You keep what is released.</p>
        )}
      </div>

      {v.open && (
        <div>
          <div
            className="relative h-2.5 overflow-hidden rounded-full bg-moss-100"
            role="progressbar"
            aria-valuenow={pct(released)}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-label="Released"
          >
            <div className="absolute inset-y-0 left-0 bg-brand-soft-strong" style={{ width: `${pct(released)}%` }} />
            <div className="absolute inset-y-0 left-0 bg-brand" style={{ width: `${pct(claimed)}%` }} />
          </div>
          <div className="mt-1.5 flex justify-between text-xs text-moss-500">
            <span>
              <span className="mr-1 inline-block h-2 w-2 rounded-full bg-brand" />
              Taken {fmt(v.colorHex, claimed)}
            </span>
            <span>
              <span className="mr-1 inline-block h-2 w-2 rounded-full bg-brand-soft-strong" />
              Released ≈ {fmt(v.colorHex, released)}
            </span>
          </div>
        </div>
      )}

      <dl className="divide-y divide-moss-100 border-y border-moss-100">
        {v.open && (
          <Row label={isPayee ? 'You can take now' : 'Payee can take now'}>
            <span className="text-brand-text">≈ {money(due)}</span>
          </Row>
        )}
        <Row label="Period">
          {v.end - v.start < 2n * 86_400n ? `${dateTime(v.start)} → ${dateTime(v.end)}` : `${date(v.start)} → ${date(v.end)}`}
        </Row>
        <Row label={v.open ? 'Timing' : 'Duration'}>
          {!v.open
            ? duration(v.end - v.start)
            : now < v.start
              ? relative(v.start, now, 'Starts', 'Started')
              : relative(v.end, now, 'Ends', 'Ended')}
        </Row>
        {!v.open && !unreadable && <Row label={v.role === 'depositor' ? 'Paid to the payee' : 'Paid to you'}>{money(claimed)}</Row>}
        {!v.open && !unreadable && v.refunded > 0n && (
          <Row label={v.role === 'payee' ? 'Returned to the payer' : 'Returned to you'}>{money(v.refunded)}</Row>
        )}
      </dl>
      {v.chain.state.status === 'unreadable' && (
        <p className="text-sm text-rose-700">
          The app found this vault, but cannot follow it on the chain, so the amounts are not known. Your other vaults
          are not affected. Details: {v.chain.state.reason}
        </p>
      )}
      <div>
        <div className="flex gap-4">
          <button className="text-sm text-brand-text hover:underline" aria-expanded={showActivity} onClick={() => setShowActivity((x) => !x)}>
            {showActivity ? 'Hide activity' : `Activity (${v.history.length})`}
          </button>
          <button className="text-sm text-brand-text hover:underline" onClick={() => setRenaming(true)}>
            Rename
          </button>
        </div>
        {showActivity && <VaultActivity v={v} />}
      </div>

      {v.open && isPayee && due > 0n && !blocked('claim') && <ProofDestinationNotice action="To take tokens" />}
      {v.open && (
        <div className="flex flex-wrap gap-2">
          {isPayee && (
            <Button busy={task.busy} disabled={due === 0n || blocked('claim')} onClick={() => void doClaim()}>
              {due === 0n ? 'Nothing to take yet' : `Take ≈ ${money(due)}`}
            </Button>
          )}
          <Button variant="secondary" disabled={task.busy || blocked('cancel')} onClick={() => setConfirmCancel(true)}>
            Stop vault
          </Button>
        </div>
      )}
      {(blocked('claim') || blocked('cancel')) && v.open && (
        <p className="text-xs text-moss-500">This vault was made with an older version. Use the developer app to stop it.</p>
      )}
      {task.view}

      <LabelEditor v={v} open={renaming} onClose={() => setRenaming(false)} />
      <Modal open={confirmCancel} title="Stop this vault?" onClose={() => setConfirmCancel(false)}>
        <CancelPreview v={v} />
        <div className="mt-4">
          <ProofDestinationNotice action="To stop this vault" />
        </div>
        <div className="mt-6 flex justify-end gap-2">
          <Button variant="secondary" onClick={() => setConfirmCancel(false)}>
            Keep it
          </Button>
          <Button variant="danger" onClick={() => void doCancel()}>
            Stop vault
          </Button>
        </div>
      </Modal>
    </Card>
  );
}

/** The user's own name for a vault: only this user sees it, in this browser. */
function LabelEditor({ v, open, onClose }: { v: VaultView; open: boolean; onClose: () => void }) {
  const { labels, setLabel } = useApp();
  const own = labels[v.id];
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (open) {
      setText(own ?? '');
      setError(null);
    }
  }, [open, own]);

  const save = async (label: string) => {
    setBusy(true);
    setError(null);
    try {
      await setLabel(v.id, label);
      onClose();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal open={open} title="Rename this vault" onClose={onClose}>
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          void save(text);
        }}
      >
        {v.name ? (
          <p className="text-sm text-moss-700">
            {v.role === 'payee' ? 'Name from the payer' : 'Name in the vault (the payee sees it too)'}:{' '}
            <span className="font-medium">{v.name}</span>
          </p>
        ) : (
          <p className="text-sm text-moss-700">This vault has no name from the payer.</p>
        )}
        <Field label="Your name for this vault" error={error} hint="Only you see it, in this browser. It is not on the chain.">
          <Input autoFocus value={text} placeholder={v.name || 'For example: Salary'} maxLength={VAULT_NAME_MAX} onChange={(e) => setText(e.target.value)} />
        </Field>
        <div className="flex flex-wrap justify-end gap-2">
          {own && (
            <Button type="button" variant="secondary" disabled={busy} onClick={() => void save('')}>
              Remove my name
            </Button>
          )}
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" busy={busy}>
            Save
          </Button>
        </div>
      </form>
    </Modal>
  );
}

function CancelPreview({ v }: { v: VaultView }) {
  const now = useNow(1_000);
  const { toPayee, toDepositor } = cancelSplit(v, now);
  const you = (party: 'payee' | 'depositor') => v.role === party || v.role === 'both';
  const { fmtWithSymbol } = useTokens();
  return (
    <div className="space-y-4">
      <p className="text-moss-700">
        The vault closes now. The payee gets what is released and not yet taken. The payer gets back the rest. You cannot undo
        this.
      </p>
      <dl className="rounded-xl bg-moss-50 px-4 py-2">
        <Row label={you('payee') ? 'To you (payee)' : 'To the payee'}>≈ {fmtWithSymbol(v.colorHex, toPayee)}</Row>
        <Row label={you('depositor') ? 'Back to you (payer)' : 'Back to the payer'}>≈ {fmtWithSymbol(v.colorHex, toDepositor)}</Row>
      </dl>
      <p className="text-xs text-moss-500">
        Estimate at {dateTime(now)}. The amounts change a little each second while the vault releases.
      </p>
    </div>
  );
}
