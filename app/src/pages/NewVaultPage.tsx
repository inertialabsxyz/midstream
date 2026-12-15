// Make a vault: the payer locks a shielded token for a payee. With several
// payees, the page makes a group of vaults: one vault and one transaction for
// each payee, with the same token, period and name (vault-group.ts).
import { useEffect, useMemo, useRef, useState } from 'react';
import { useApp, useTokens } from '../app-state';
import { useShieldedBalances } from '../components/balances';
import { date, dateTime, duration, Token } from '../components/format';
import { TestTokenFaucet } from '../components/TestTokenFaucet';
import { PrivacyNote, PrivateMark } from '../components/Privacy';
import { TokenEditor } from '../components/TokenEditor';
import { txSteps, useTask } from '../components/task';
import { Button, Card, Field, Input, Notice, PageTitle, Row, Select, Spinner, TextArea } from '../components/ui';
import { VAULT_NAME_MAX, checkVaultName, decodePaymentAddress } from '../../../contracts/private-vaults-delivery.js';
import { MAX_PAYEES, createVaultGroup } from '../midnight/vault-group';
import { formatAmount } from '../midnight/common';
import { errorText } from '../midnight/wallet';
import { allKeys } from '../midnight/note-key';
import { forgetPayLink, readPayLink, shortAddress } from '../midnight/pay-link';
import { bytesToHex } from '../midnight/common';
import { nowClock } from '../midnight/vault-view';
import { ProofDestinationNotice } from '../components/ProofDestination';

const HOUR = 3_600n;
const DAY = 24n * HOUR;

/** The quick choices for the release period. */
const PRESETS: { id: string; label: string; seconds: bigint }[] = [
  { id: '1h', label: '1 hour', seconds: HOUR },
  { id: '6h', label: '6 hours', seconds: 6n * HOUR },
  { id: '1d', label: '1 day', seconds: DAY },
  { id: '1w', label: '1 week', seconds: 7n * DAY },
  { id: '1m', label: '1 month', seconds: 30n * DAY },
  { id: '3m', label: '3 months', seconds: 91n * DAY },
  { id: '1y', label: '1 year', seconds: 365n * DAY },
];

/** The units of a custom period. A month is 30 days. */
const UNITS: { id: string; label: string; seconds: bigint }[] = [
  { id: 'minutes', label: 'minutes', seconds: 60n },
  { id: 'hours', label: 'hours', seconds: HOUR },
  { id: 'days', label: 'days', seconds: DAY },
  { id: 'weeks', label: 'weeks', seconds: 7n * DAY },
  { id: 'months', label: 'months (30 days)', seconds: 30n * DAY },
];

type Length = { kind: 'preset'; id: string } | { kind: 'custom' } | { kind: 'date' };

/** A date for <input type="datetime-local"> (local time). */
const toLocalInput = (s: bigint) => {
  const d = new Date(Number(s) * 1000);
  d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
  return d.toISOString().slice(0, 16);
};
const fromLocalInput = (t: string): bigint | null => {
  const ms = new Date(t).getTime();
  return Number.isNaN(ms) ? null : BigInt(Math.floor(ms / 1000));
};

/** The size of a name in UTF-8 bytes (the limit of the sealed note). */
const nameBytes = (t: string) => new TextEncoder().encode(t.normalize('NFC').trim()).length;

function nameError(t: string): string | null {
  try {
    checkVaultName(t);
    return null;
  } catch (e) {
    return (e as Error).message.startsWith('The name has a control')
      ? 'The name has a character that is not permitted (for example a line break).'
      : 'The name is too long. Make it shorter.';
  }
}

type PayeeCheck = { ok: boolean; error: string | null };

/** One payee of the form: a payment address and an amount. */
type PayeeRow = { key: number; address: string; amountText: string };

/** Checks the payee addresses: valid, long form, not the user's own, and not two times in the list. */
function usePayeeChecks(rows: PayeeRow[]): PayeeCheck[] {
  const { session, noteKeys } = useApp();
  return useMemo(() => {
    const seen = new Set<string>();
    return rows.map((r): PayeeCheck => {
      const t = r.address.trim();
      if (!t) return { ok: false, error: null };
      try {
        const a = decodePaymentAddress(t);
        if (a.zswapEncKey === undefined) {
          return { ok: false, error: 'This is an old, short payment address. Ask the payee for the address on their "Get paid" page.' };
        }
        if (bytesToHex(a.coinKey) === session.coinPublicKey.toLowerCase()) {
          return {
            ok: false,
            error:
              'This address is for the wallet account that is connected now. Use the address of the person that you pay. ' +
              'Note: two wallets made from the same recovery phrase have the same account.',
          };
        }
        if (allKeys(noteKeys).some((k) => bytesToHex(k.publicKey) === bytesToHex(a.encKey))) {
          return {
            ok: false,
            error:
              'This address has one of your note keys, but a different wallet account. Only you can read its vaults. ' +
              'Use the address of the person that you pay.',
          };
        }
        const id = bytesToHex(a.coinKey) + bytesToHex(a.encKey);
        if (seen.has(id)) return { ok: false, error: 'This payee is already in the list. Give one amount for each payee.' };
        seen.add(id);
        return { ok: true, error: null };
      } catch {
        return { ok: false, error: 'This is not a payment address. A payment address starts with "pvault1".' };
      }
    });
  }, [rows, session.coinPublicKey, noteKeys]);
}

/** "about 1,250 USDx a day", or per hour for a period shorter than 2 days. */
export function useRateText() {
  const { fmtWithSymbol } = useTokens();
  return (colorHex: string, total: bigint, start: bigint, end: bigint): string => {
    const length = end > start ? end - start : 1n;
    const [unit, size] = length < 2n * DAY ? ['an hour', HOUR] : ['a day', DAY];
    return `about ${fmtWithSymbol(colorHex, (total * size) / length, 4)} ${unit}`;
  };
}

export function NewVaultPage({ onDone }: { onDone: () => void }) {
  const { session, noteKey, contractProviders, refreshVaults } = useApp();
  const { fmt, fmtWithSymbol, parse, decimals, info } = useTokens();
  const rateText = useRateText();
  const { tokens, error: tokensError, loading, reload } = useShieldedBalances();
  // From a payment link (#pay/<address>), if the user opened one.
  const [fromLink] = useState(() => readPayLink());
  const badLink = !fromLink && window.location.hash.startsWith('#pay/');
  const nextKey = useRef(1);
  const [rows, setRows] = useState<PayeeRow[]>(() => [{ key: 0, address: fromLink ?? '', amountText: '' }]);
  const setRow = (key: number, change: Partial<PayeeRow>) => setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...change } : r)));
  const addRow = () => setRows((rs) => [...rs, { key: nextKey.current++, address: '', amountText: '' }]);
  const removeRow = (key: number) => setRows((rs) => rs.filter((r) => r.key !== key));
  const several = rows.length > 1;
  const [name, setName] = useState('');
  const nameProblem = nameError(name);
  const [colorHex, setColorHex] = useState<string | null>(null);
  // After a group failed part way: the start and end of the vaults that are made. The rest use them too.
  const [groupTimes, setGroupTimes] = useState<{ start: bigint; end: bigint; made: number } | null>(null);
  const [startNow, setStartNow] = useState(true);
  const [startText, setStartText] = useState(() => toLocalInput(nowClock() + DAY));
  const [length, setLength] = useState<Length>({ kind: 'preset', id: '1m' });
  const [customCount, setCustomCount] = useState('2');
  const [customUnit, setCustomUnit] = useState('hours');
  const [endText, setEndText] = useState(() => toLocalInput(nowClock() + 30n * DAY));
  const [reviewed, setReviewed] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const task = useTask();
  const payeeChecks = usePayeeChecks(rows);

  useEffect(() => {
    if (!colorHex && tokens && tokens.length > 0) setColorHex(tokens[0]!.colorHex);
  }, [tokens, colorHex]);
  const token = tokens?.find((t) => t.colorHex === colorHex);

  /** The period in seconds, or null (then the end is a date). */
  const periodSeconds = useMemo((): bigint | null => {
    if (length.kind === 'preset') return PRESETS.find((p) => p.id === length.id)!.seconds;
    if (length.kind === 'custom') {
      const n = /^\d+$/.test(customCount.trim()) ? BigInt(customCount.trim()) : 0n;
      return n * UNITS.find((u) => u.id === customUnit)!.seconds;
    }
    return null;
  }, [length, customCount, customUnit]);

  // The numbers of the form, or the first problem. A start of "now" is
  // calculated again when the user clicks.
  const plan = useMemo(() => {
    const values = rows.map((r) => (token && r.amountText.trim() ? parse(token.colorHex, r.amountText) : null));
    const total = values.reduce<bigint>((a, v) => a + (v ?? 0n), 0n);
    const start = groupTimes ? groupTimes.start : startNow ? nowClock() : fromLocalInput(startText);
    const end = groupTimes ? groupTimes.end : start === null ? null : periodSeconds !== null ? start + periodSeconds : fromLocalInput(endText);
    const which = (i: number) => (several ? ` (payee ${i + 1})` : '');
    let problem: string | null = null;
    const badPayee = payeeChecks.findIndex((c) => !c.ok);
    const badValue = values.findIndex((v) => v === null || v === 0n);
    if (badPayee >= 0) problem = `Add the payment address of the payee${which(badPayee)}.`;
    else if (nameProblem) problem = nameProblem;
    else if (!token) problem = 'Choose a token.';
    else if (badValue >= 0) {
      const d = decimals(token.colorHex);
      problem = (d === 0 ? 'Type an amount (a whole number)' : `Type an amount, with not more than ${d} decimal places`) + `${which(badValue)}.`;
    } else if (total > token.balance) problem = `You have ${fmtWithSymbol(token.colorHex, token.balance)}${several ? `, and the total is ${fmtWithSymbol(token.colorHex, total)}` : ''}.`;
    else if (start === null) problem = 'Choose a start date.';
    else if (periodSeconds !== null && periodSeconds === 0n && !groupTimes) problem = 'Type the length of the release period.';
    else if (end === null || end <= start) problem = 'The end must be after the start.';
    return { values, total, start, end, problem };
  }, [rows, several, groupTimes, startNow, startText, periodSeconds, endText, payeeChecks, nameProblem, token, parse, decimals, fmtWithSymbol]);

  const create = () =>
    task.run(txSteps, async (progress) => {
      if (plan.problem || plan.start === null || plan.end === null || !token) throw new Error(plan.problem ?? 'Check the form');
      // "Now" is the time of the click: the release starts at once and keeps its length.
      // A group that failed part way keeps its times, so that all its vaults have the same period.
      const start = groupTimes ? groupTimes.start : startNow ? nowClock() : plan.start;
      const end = groupTimes ? groupTimes.end : startNow ? plan.end + (start - plan.start) : plan.end;
      const todo = rows.map((r, i) => ({ key: r.key, payeeAddress: r.address, amount: plan.values[i]! }));
      const { providers, address } = await contractProviders();
      let made = groupTimes?.made ?? 0;
      try {
        await createVaultGroup(
          session,
          providers,
          address,
          noteKey,
          { colorHex: token.colorHex, start, end, name: checkVaultName(name), payees: todo },
          progress,
          (i) => {
            made++;
            setRows((rs) => rs.filter((r) => r.key !== todo[i]!.key));
            // Key 0 is the first payee: the one from a payment link, if any.
            if (todo[i]!.key === 0) forgetPayLink();
          },
        );
      } catch (e) {
        if (made === 0) throw e;
        setGroupTimes({ start, end, made });
        void refreshVaults();
        throw new Error(
          `${made} of ${(groupTimes?.made ?? 0) + todo.length} vaults are made. The next one failed: ${errorText(e)} ` +
            'The payees that are left are still in the form. Click "Lock tokens" to try again. They get the same period.',
        );
      }
      setGroupTimes(null);
      forgetPayLink();
      progress('Done. Updating your vaults…');
      await refreshVaults();
      onDone();
    });

  return (
    <>
      <PageTitle
        title="New private vault"
        subtitle="Lock shielded tokens for one payee or more. They release steadily from the start to the end. Only you and each payee can see the terms."
      />
      <PrivacyNote />
      <div className="grid gap-6 lg:grid-cols-[1fr_22rem]">
        <Card className="space-y-6">
          {fromLink && rows[0]?.key === 0 && rows[0].address.trim() === fromLink && (
            <Notice kind="info">
              From the payment link: <span className="font-mono">{shortAddress(fromLink)}</span>. Check the start and the end of the
              address with the payee before you lock tokens.
            </Notice>
          )}
          {badLink && <Notice kind="warn">The link that you opened has no valid payment address. Ask the payee for a new link.</Notice>}
          {groupTimes && (
            <Notice kind="warn" title={`${groupTimes.made} vault${groupTimes.made === 1 ? ' is' : 's are'} made`}>
              The payees below do not have a vault yet. Click "Lock tokens" to try again. Their vaults get the same token, name and
              period as the vaults that are made.
            </Notice>
          )}

          <fieldset>
            <legend className="mb-1.5 flex w-full items-center justify-between text-sm font-medium text-moss-800">
              Token
              <button type="button" className="text-sm font-normal text-brand-text hover:underline" onClick={() => void reload()}>
                {loading ? <Spinner /> : 'Reload'}
              </button>
            </legend>
            {tokensError && <Notice kind="error">{tokensError}</Notice>}
            {tokens && tokens.length === 0 && (
              <div className="space-y-3">
                <Notice kind="warn">Your wallet has no shielded tokens. A vault holds a shielded token.</Notice>
                <TestTokenFaucet onMinted={() => void reload()} />
              </div>
            )}
            <div className="space-y-2">
              {tokens?.map((t) => (
                <div
                  key={t.colorHex}
                  className={`flex items-center justify-between gap-3 rounded-xl border px-4 py-3 ${colorHex === t.colorHex ? 'border-brand-ring bg-white ring-1 ring-brand-ring' : 'border-moss-300 hover:bg-moss-50'}`}
                >
                  <label className="flex flex-1 cursor-pointer items-center gap-3">
                    <input
                      type="radio"
                      name="token"
                      className="radio"
                      checked={colorHex === t.colorHex}
                      onChange={() => {
                        setColorHex(t.colorHex);
                        setRows((rs) => rs.map((r) => ({ ...r, amountText: '' })));
                      }}
                    />
                    <Token colorHex={t.colorHex} showName />
                  </label>
                  <span className="text-sm text-moss-600">{fmt(t.colorHex, t.balance)} available</span>
                  <button type="button" className="text-sm text-brand-text hover:underline" onClick={() => setEditing(t.colorHex)}>
                    {info(t.colorHex) ? 'Edit name' : 'Name it'}
                  </button>
                </div>
              ))}
            </div>
            {tokens?.some((t) => !info(t.colorHex)) && (
              <p className="mt-2 text-sm text-moss-500">A token without a name shows in its smallest unit. Name it to show its symbol and decimals.</p>
            )}
          </fieldset>

          <fieldset className="space-y-4">
            <legend className="mb-1.5 text-sm font-medium text-moss-800">{several ? `Payees (${rows.length})` : 'Payee'}</legend>
            {rows.map((r, i) => (
              <div key={r.key} className={several ? 'space-y-3 rounded-xl border border-moss-200 p-4' : 'space-y-3'}>
                {several && (
                  <div className="flex items-center justify-between">
                    <span className="text-sm font-medium text-moss-700">Payee {i + 1}</span>
                    <button
                      type="button"
                      className="text-sm text-brand-text hover:underline disabled:opacity-50"
                      disabled={task.busy}
                      onClick={() => removeRow(r.key)}
                    >
                      Remove
                    </button>
                  </div>
                )}
                <Field
                  label="Payment address"
                  error={payeeChecks[i]?.error}
                  hint={payeeChecks[i]?.ok ? '✓ Valid payment address' : 'The payee gets it on their "Get paid" page.'}
                >
                  <TextArea
                    rows={3}
                    placeholder="pvault1…"
                    value={r.address}
                    disabled={!!groupTimes}
                    onChange={(e) => {
                      setRow(r.key, { address: e.target.value });
                      if (r.key === 0 && !e.target.value.trim()) forgetPayLink();
                    }}
                    spellCheck={false}
                  />
                </Field>
                <Field
                  label="Amount"
                  hint={token ? (info(token.colorHex) ? `In ${info(token.colorHex)!.symbol}.` : 'In the smallest unit of the token.') : undefined}
                >
                  <div className="flex gap-2">
                    <Input
                      inputMode="decimal"
                      placeholder="0"
                      value={r.amountText}
                      disabled={!!groupTimes}
                      onChange={(e) => setRow(r.key, { amountText: e.target.value.replace(/[^\d.,]/g, '') })}
                    />
                    {!several && (
                      <Button
                        variant="secondary"
                        type="button"
                        disabled={!token}
                        onClick={() => token && setRow(r.key, { amountText: formatAmount(token.balance, decimals(token.colorHex)) })}
                      >
                        Max
                      </Button>
                    )}
                  </div>
                </Field>
              </div>
            ))}
            {!groupTimes && rows.length < MAX_PAYEES && (
              <button type="button" className="text-sm font-medium text-brand-text hover:underline" disabled={task.busy} onClick={addRow}>
                + Add another payee
              </button>
            )}
            {several && (
              <p className="text-sm text-moss-500">
                The app makes one vault for each payee, with the same token, period and name. You approve one transaction for each
                payee. Each payee sees only their own vault.
              </p>
            )}
          </fieldset>

          <Field
            label={several ? 'Group name (optional)' : 'Name (optional)'}
            error={nameProblem}
            hint={`${several ? 'Each payee sees' : 'The payee sees'} this name too. It is encrypted, as the other terms of the vault. ${nameBytes(name)}/${VAULT_NAME_MAX}`}
          >
            <Input
              placeholder={several ? 'For example: Team bonus, Q1' : 'For example: Rent, March'}
              value={name}
              disabled={!!groupTimes}
              onChange={(e) => setName(e.target.value)}
              maxLength={VAULT_NAME_MAX}
            />
          </Field>



          {groupTimes ? (
            <div>
              <p className="mb-1.5 text-sm font-medium text-moss-800">Period</p>
              <p className="text-sm text-moss-700">
                {dateTime(groupTimes.start)} → {dateTime(groupTimes.end)} (the same as the vaults that are made)
              </p>
            </div>
          ) : (
            <>
            <fieldset className="space-y-3">
              <legend className="mb-1.5 text-sm font-medium text-moss-800">Start</legend>
              <div className="flex gap-2">
                <Choice active={startNow} onClick={() => setStartNow(true)}>
                  Now
                </Choice>
                <Choice active={!startNow} onClick={() => setStartNow(false)}>
                  On a date
                </Choice>
              </div>
              {!startNow && <Input type="datetime-local" value={startText} onChange={(e) => setStartText(e.target.value)} />}
            </fieldset>

            <fieldset className="space-y-3">
              <legend className="mb-1.5 text-sm font-medium text-moss-800">Release over</legend>
              <div className="flex flex-wrap gap-2">
                {PRESETS.map((p) => (
                  <Choice key={p.id} active={length.kind === 'preset' && length.id === p.id} onClick={() => setLength({ kind: 'preset', id: p.id })}>
                    {p.label}
                  </Choice>
                ))}
                <Choice active={length.kind === 'custom'} onClick={() => setLength({ kind: 'custom' })}>
                  Other
                </Choice>
                <Choice active={length.kind === 'date'} onClick={() => setLength({ kind: 'date' })}>
                  Until a date
                </Choice>
              </div>
              {length.kind === 'custom' && (
                <div className="flex gap-2">
                  <Input
                    className="w-28"
                    inputMode="numeric"
                    aria-label="Length"
                    value={customCount}
                    onChange={(e) => setCustomCount(e.target.value.replace(/[^\d]/g, ''))}
                  />
                  <Select aria-label="Unit" value={customUnit} onChange={(e) => setCustomUnit(e.target.value)}>
                    {UNITS.map((u) => (
                      <option key={u.id} value={u.id}>
                        {u.label}
                      </option>
                    ))}
                  </Select>
                </div>
              )}
              {length.kind === 'date' && <Input type="datetime-local" value={endText} onChange={(e) => setEndText(e.target.value)} />}
            </fieldset>
            </>
          )}
        </Card>

        <div className="space-y-4">
          <Card className="lg:sticky lg:top-6">
            <h2 className="mb-3 font-semibold">Summary</h2>
            <dl className="divide-y divide-moss-100">
              {name.trim() && !nameProblem && <Row label="Name">{checkVaultName(name)}</Row>}
              {several && <Row label="Payees">{rows.length}</Row>}
              <Row label={several ? 'Total' : 'Amount'}>{plan.total > 0n && token ? fmtWithSymbol(token.colorHex, plan.total) : '—'}</Row>
              <Row label="Token">{token ? <Token colorHex={token.colorHex} /> : '—'}</Row>
              <Row label="Starts">{plan.start ? (startNow && !groupTimes ? 'Now' : dateTime(plan.start)) : '—'}</Row>
              <Row label="Ends">
                {plan.end && plan.start !== null && plan.end > plan.start
                  ? plan.end - plan.start < 2n * DAY
                    ? dateTime(plan.end)
                    : date(plan.end)
                  : '—'}
              </Row>
              {plan.start !== null && plan.end !== null && plan.end > plan.start && (
                <>
                  <Row label="Length">{duration(plan.end - plan.start)}</Row>
                  {plan.total > 0n && token ? (
                    <Row label={several ? 'Releases in total' : 'Releases'}>{rateText(token.colorHex, plan.total, plan.start, plan.end)}</Row>
                  ) : null}
                </>
              )}
            </dl>
            <p className="mt-4 text-sm text-moss-600">
              {several
                ? 'You or a payee can stop a vault at any time. Then that payee keeps what is released, and you get back the rest. The other vaults do not change.'
                : 'You or the payee can stop the vault at any time. Then the payee keeps what is released, and you get back the rest.'}
            </p>
            <p className="mt-3 flex items-start gap-1.5 text-sm text-moss-600">
              <PrivateMark /> The amount, the payee and the dates are encrypted. The public chain shows only a commitment and a
              zero-knowledge proof.
            </p>
            <div className="mt-4">
              <ProofDestinationNotice action="To lock the tokens" />
            </div>
            <label className="mt-4 flex items-start gap-2 text-sm">
              <input type="checkbox" className="mt-0.5 accent-brand-text" checked={reviewed} onChange={(e) => setReviewed(e.target.checked)} />
              <span>{several ? 'I checked the payment address of each payee.' : 'I checked the payment address of the payee.'}</span>
            </label>
            <Button size="lg" className="mt-4 w-full" busy={task.busy} disabled={!!plan.problem || !reviewed} onClick={() => void create()}>
              {several ? `Lock tokens (${rows.length} transactions)` : 'Lock tokens'}
            </Button>
            {plan.problem && !task.busy && <p className="mt-2 text-sm text-moss-500">{plan.problem}</p>}
            <div className="mt-4 space-y-2">{task.view}</div>
          </Card>
        </div>
      </div>
      <TokenEditor colorHex={editing} sample={tokens?.find((t) => t.colorHex === editing)?.balance} onClose={() => setEditing(null)} />
    </>
  );
}

const Choice = ({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }) => (
  <button
    type="button"
    aria-pressed={active}
    onClick={onClick}
    className={`rounded-xl border px-3.5 py-2 text-sm font-medium ${active ? 'border-brand bg-brand text-brand-ink' : 'border-moss-300 bg-white text-moss-700 hover:bg-moss-50'}`}
  >
    {children}
  </button>
);
