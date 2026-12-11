// Make a vault: the payer locks a shielded token for a payee.
import { useEffect, useMemo, useState } from 'react';
import { useApp, useTokens } from '../app-state';
import { useShieldedBalances } from '../components/balances';
import { date, dateTime, duration, Token } from '../components/format';
import { TokenEditor } from '../components/TokenEditor';
import { txSteps, useTask } from '../components/task';
import { Button, Card, Field, Input, Notice, PageTitle, Row, Select, Spinner, TextArea } from '../components/ui';
import { VAULT_NAME_MAX, checkVaultName, decodePaymentAddress } from '../../../contracts/private-vaults-delivery.js';
import { createVault } from '../midnight/private-vault-api';
import { formatAmount } from '../midnight/common';
import { allKeys } from '../midnight/note-key';
import { forgetPayLink, readPayLink, shortAddress } from '../midnight/pay-link';
import { bytesToHex } from '../midnight/common';
import { nowClock } from '../midnight/vault-view';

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

function usePayeeCheck(text: string): { ok: boolean; error: string | null } {
  const { session, noteKeys } = useApp();
  return useMemo(() => {
    const t = text.trim();
    if (!t) return { ok: false, error: null };
    try {
      const a = decodePaymentAddress(t);
      if (a.zswapEncKey === undefined) {
        return { ok: false, error: 'This is an old, short payment address. Ask the payee for the address on their "Get paid" page.' };
      }
      const mine =
        bytesToHex(a.coinKey) === session.coinPublicKey.toLowerCase() ||
        allKeys(noteKeys).some((k) => bytesToHex(k.publicKey) === bytesToHex(a.encKey));
      if (mine) return { ok: false, error: 'This is your own payment address. Use the address of the person that you pay.' };
      return { ok: true, error: null };
    } catch {
      return { ok: false, error: 'This is not a payment address. A payment address starts with "pvault1".' };
    }
  }, [text, session.coinPublicKey, noteKeys]);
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
  const [payee, setPayee] = useState(fromLink ?? '');
  const [name, setName] = useState('');
  const nameProblem = nameError(name);
  const [colorHex, setColorHex] = useState<string | null>(null);
  const [amountText, setAmountText] = useState('');
  const [startNow, setStartNow] = useState(true);
  const [startText, setStartText] = useState(() => toLocalInput(nowClock() + DAY));
  const [length, setLength] = useState<Length>({ kind: 'preset', id: '1m' });
  const [customCount, setCustomCount] = useState('2');
  const [customUnit, setCustomUnit] = useState('hours');
  const [endText, setEndText] = useState(() => toLocalInput(nowClock() + 30n * DAY));
  const [reviewed, setReviewed] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const task = useTask();
  const payeeCheck = usePayeeCheck(payee);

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
    const value = token && amountText.trim() ? parse(token.colorHex, amountText) : null;
    const start = startNow ? nowClock() : fromLocalInput(startText);
    const end = start === null ? null : periodSeconds !== null ? start + periodSeconds : fromLocalInput(endText);
    let problem: string | null = null;
    if (!payeeCheck.ok) problem = 'Add the payment address of the payee.';
    else if (nameProblem) problem = nameProblem;
    else if (!token) problem = 'Choose a token.';
    else if (value === null || value === 0n) {
      const d = decimals(token.colorHex);
      problem = d === 0 ? 'Type an amount (a whole number).' : `Type an amount, with not more than ${d} decimal places.`;
    } else if (value > token.balance) problem = `You have ${fmtWithSymbol(token.colorHex, token.balance)}.`;
    else if (start === null) problem = 'Choose a start date.';
    else if (periodSeconds !== null && periodSeconds === 0n) problem = 'Type the length of the release period.';
    else if (end === null || end <= start) problem = 'The end must be after the start.';
    return { value, start, end, problem };
  }, [amountText, startNow, startText, periodSeconds, endText, payeeCheck.ok, nameProblem, token, parse, decimals, fmtWithSymbol]);

  const create = () =>
    task.run(txSteps, async (progress) => {
      if (plan.problem || plan.value === null || plan.start === null || plan.end === null || !token) throw new Error(plan.problem ?? 'Check the form');
      // "Now" is the time of the click: the release starts at once and keeps its length.
      const start = startNow ? nowClock() : plan.start;
      const end = startNow ? plan.end + (start - plan.start) : plan.end;
      const { providers, address } = await contractProviders();
      await createVault(
        session,
        providers,
        address,
        noteKey,
        { payeeAddress: payee, colorHex: token.colorHex, amount: plan.value, start, end, name },
        progress,
      );
      forgetPayLink();
      progress('Done. Updating your vaults…');
      await refreshVaults();
      onDone();
    });

  return (
    <>
      <PageTitle title="New vault" subtitle="Lock tokens for a payee. They release steadily from the start to the end." />
      <div className="grid gap-6 lg:grid-cols-[1fr_22rem]">
        <Card className="space-y-6">
          {fromLink && payee.trim() === fromLink && (
            <Notice kind="info">
              From the payment link: <span className="font-mono">{shortAddress(fromLink)}</span>. Check the start and the end of the
              address with the payee before you lock tokens.
            </Notice>
          )}
          {badLink && <Notice kind="warn">The link that you opened has no valid payment address. Ask the payee for a new link.</Notice>}
          <Field
            label="Payee's payment address"
            error={payeeCheck.error}
            hint={payeeCheck.ok ? '✓ Valid payment address' : 'The payee gets it on their "Get paid" page.'}
          >
            <TextArea rows={3} placeholder="pvault1…" value={payee}
              onChange={(e) => {
                setPayee(e.target.value);
                if (!e.target.value.trim()) forgetPayLink();
              }} spellCheck={false} />
          </Field>

          <Field
            label="Name (optional)"
            error={nameProblem}
            hint={`The payee sees this name too. It is encrypted, as the other terms of the vault. ${nameBytes(name)}/${VAULT_NAME_MAX}`}
          >
            <Input placeholder="For example: Rent, March" value={name} onChange={(e) => setName(e.target.value)} maxLength={VAULT_NAME_MAX} />
          </Field>

          <fieldset>
            <legend className="mb-1.5 flex w-full items-center justify-between text-sm font-medium text-stone-800">
              Token
              <button type="button" className="text-sm font-normal text-teal-800 hover:underline" onClick={() => void reload()}>
                {loading ? <Spinner /> : 'Reload'}
              </button>
            </legend>
            {tokensError && <Notice kind="error">{tokensError}</Notice>}
            {tokens && tokens.length === 0 && (
              <Notice kind="warn">Your wallet has no shielded tokens. A vault holds a shielded token.</Notice>
            )}
            <div className="space-y-2">
              {tokens?.map((t) => (
                <div
                  key={t.colorHex}
                  className={`flex items-center justify-between gap-3 rounded-xl border px-4 py-3 ${colorHex === t.colorHex ? 'border-teal-600 bg-teal-50/50 ring-2 ring-teal-600/20' : 'border-stone-300 hover:bg-stone-50'}`}
                >
                  <label className="flex flex-1 cursor-pointer items-center gap-3">
                    <input
                      type="radio"
                      name="token"
                      className="accent-teal-700"
                      checked={colorHex === t.colorHex}
                      onChange={() => {
                        setColorHex(t.colorHex);
                        setAmountText('');
                      }}
                    />
                    <Token colorHex={t.colorHex} showName />
                  </label>
                  <span className="text-sm text-stone-600">{fmt(t.colorHex, t.balance)} available</span>
                  <button type="button" className="text-sm text-teal-800 hover:underline" onClick={() => setEditing(t.colorHex)}>
                    {info(t.colorHex) ? 'Edit name' : 'Name it'}
                  </button>
                </div>
              ))}
            </div>
            {tokens?.some((t) => !info(t.colorHex)) && (
              <p className="mt-2 text-sm text-stone-500">A token without a name shows in its smallest unit. Name it to show its symbol and decimals.</p>
            )}
          </fieldset>

          <Field
            label="Amount"
            hint={token ? (info(token.colorHex) ? `In ${info(token.colorHex)!.symbol}.` : 'In the smallest unit of the token.') : undefined}
          >
            <div className="flex gap-2">
              <Input
                inputMode="decimal"
                placeholder="0"
                value={amountText}
                onChange={(e) => setAmountText(e.target.value.replace(/[^\d.,]/g, ''))}
              />
              <Button
                variant="secondary"
                type="button"
                disabled={!token}
                onClick={() => token && setAmountText(formatAmount(token.balance, decimals(token.colorHex)))}
              >
                Max
              </Button>
            </div>
          </Field>

          <fieldset className="space-y-3">
            <legend className="mb-1.5 text-sm font-medium text-stone-800">Start</legend>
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
            <legend className="mb-1.5 text-sm font-medium text-stone-800">Release over</legend>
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
        </Card>

        <div className="space-y-4">
          <Card className="lg:sticky lg:top-6">
            <h2 className="mb-3 font-semibold">Summary</h2>
            <dl className="divide-y divide-stone-100">
              {name.trim() && !nameProblem && <Row label="Name">{checkVaultName(name)}</Row>}
              <Row label="Amount">{plan.value && token ? fmtWithSymbol(token.colorHex, plan.value) : '—'}</Row>
              <Row label="Token">{token ? <Token colorHex={token.colorHex} /> : '—'}</Row>
              <Row label="Starts">{plan.start ? (startNow ? 'Now' : dateTime(plan.start)) : '—'}</Row>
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
                  {plan.value && token ? <Row label="Releases">{rateText(token.colorHex, plan.value, plan.start, plan.end)}</Row> : null}
                </>
              )}
            </dl>
            <p className="mt-4 text-sm text-stone-600">
              You or the payee can stop the vault at any time. Then the payee keeps what is released, and you get back the rest.
            </p>
            <label className="mt-4 flex items-start gap-2 text-sm">
              <input type="checkbox" className="mt-0.5 accent-teal-700" checked={reviewed} onChange={(e) => setReviewed(e.target.checked)} />
              <span>I checked the payment address of the payee.</span>
            </label>
            <Button size="lg" className="mt-4 w-full" busy={task.busy} disabled={!!plan.problem || !reviewed} onClick={() => void create()}>
              Lock tokens
            </Button>
            {plan.problem && !task.busy && <p className="mt-2 text-sm text-stone-500">{plan.problem}</p>}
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
    className={`rounded-xl border px-3.5 py-2 text-sm font-medium ${active ? 'border-teal-700 bg-teal-700 text-white' : 'border-stone-300 bg-white text-stone-700 hover:bg-stone-50'}`}
  >
    {children}
  </button>
);
