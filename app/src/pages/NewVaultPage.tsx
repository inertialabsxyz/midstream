// Make a vault: the payer locks a shielded token for a payee.
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useApp } from '../app-state';
import { amount, date, dateTime, duration, Token, tokenName } from '../components/format';
import { txSteps, useTask } from '../components/task';
import { Button, Card, Field, Input, Notice, PageTitle, Row, Spinner, TextArea } from '../components/ui';
import { decodePaymentAddress } from '../../../contracts/private-vaults-delivery.js';
import { createVault } from '../midnight/private-vault-api';
import { nowClock, perDay } from '../midnight/vault-view';
import { errorText } from '../midnight/wallet';

const DAY = 86_400n;
const LENGTHS: { id: string; label: string; seconds: bigint }[] = [
  { id: '1w', label: '1 week', seconds: 7n * DAY },
  { id: '1m', label: '1 month', seconds: 30n * DAY },
  { id: '3m', label: '3 months', seconds: 91n * DAY },
  { id: '6m', label: '6 months', seconds: 182n * DAY },
  { id: '1y', label: '1 year', seconds: 365n * DAY },
  { id: 'date', label: 'Until a date', seconds: 0n },
];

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

function usePayeeCheck(text: string): { ok: boolean; error: string | null } {
  return useMemo(() => {
    const t = text.trim();
    if (!t) return { ok: false, error: null };
    try {
      const a = decodePaymentAddress(t);
      if (a.zswapEncKey === undefined) {
        return { ok: false, error: 'This is an old, short payment address. Ask the payee for the address on their "Get paid" page.' };
      }
      return { ok: true, error: null };
    } catch {
      return { ok: false, error: 'This is not a payment address. A payment address starts with "pvault1".' };
    }
  }, [text]);
}

/** The shielded tokens in the wallet (balance more than 0). */
function useShieldedTokens() {
  const { session } = useApp();
  const [tokens, setTokens] = useState<{ colorHex: string; balance: bigint }[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const b = await session.api.getShieldedBalances();
      setTokens(
        Object.entries(b)
          .filter(([, v]) => v > 0n)
          .map(([colorHex, balance]) => ({ colorHex, balance }))
          .sort((a, b) => (b.balance > a.balance ? 1 : -1)),
      );
    } catch (e) {
      setError(errorText(e));
    } finally {
      setLoading(false);
    }
  }, [session]);
  useEffect(() => {
    void load();
  }, [load]);
  return { tokens, error, loading, reload: load };
}

export function NewVaultPage({ onDone }: { onDone: () => void }) {
  const { session, noteKey, contractProviders, refreshVaults } = useApp();
  const { tokens, error: tokensError, loading, reload } = useShieldedTokens();
  const [payee, setPayee] = useState('');
  const [colorHex, setColorHex] = useState<string | null>(null);
  const [amountText, setAmountText] = useState('');
  const [startNow, setStartNow] = useState(true);
  const [startText, setStartText] = useState(() => toLocalInput(nowClock() + DAY));
  const [length, setLength] = useState('1m');
  const [endText, setEndText] = useState(() => toLocalInput(nowClock() + 30n * DAY));
  const [reviewed, setReviewed] = useState(false);
  const task = useTask();
  const payeeCheck = usePayeeCheck(payee);

  useEffect(() => {
    if (!colorHex && tokens && tokens.length > 0) setColorHex(tokens[0]!.colorHex);
  }, [tokens, colorHex]);
  const token = tokens?.find((t) => t.colorHex === colorHex);

  // The numbers of the form, or the first problem.
  const plan = useMemo(() => {
    const value = /^\d+$/.test(amountText.trim()) ? BigInt(amountText.trim()) : null;
    const start = startNow ? nowClock() : fromLocalInput(startText);
    const preset = LENGTHS.find((l) => l.id === length)!;
    const end = start === null ? null : preset.id === 'date' ? fromLocalInput(endText) : start + preset.seconds;
    let problem: string | null = null;
    if (!payeeCheck.ok) problem = 'Add the payment address of the payee.';
    else if (!token) problem = 'Choose a token.';
    else if (value === null || value === 0n) problem = 'Type an amount (a whole number).';
    else if (value > token.balance) problem = `You have ${amount(token.balance)} of this token.`;
    else if (start === null) problem = 'Choose a start date.';
    else if (end === null || end <= start) problem = 'The end must be after the start.';
    return { value, start, end, problem };
  }, [amountText, startNow, startText, length, endText, payeeCheck.ok, token]);

  const create = () =>
    task.run(txSteps, async (progress) => {
      if (plan.problem || plan.value === null || plan.start === null || plan.end === null || !token) throw new Error(plan.problem ?? 'Check the form');
      const { providers, address } = await contractProviders();
      // A start of "now" is the time of the click: the release starts at once.
      await createVault(
        session,
        providers,
        address,
        noteKey,
        { payeeAddress: payee, colorHex: token.colorHex, amount: plan.value, start: plan.start, end: plan.end },
        progress,
      );
      progress('Done. Updating your vaults…');
      await refreshVaults();
      onDone();
    });

  return (
    <>
      <PageTitle title="New vault" subtitle="Lock tokens for a payee. They release steadily from the start to the end." />
      <div className="grid gap-6 lg:grid-cols-[1fr_22rem]">
        <Card className="space-y-6">
          <Field
            label="Payee's payment address"
            error={payeeCheck.error}
            hint={payeeCheck.ok ? '✓ Valid payment address' : 'The payee gets it on their "Get paid" page.'}
          >
            <TextArea rows={3} placeholder="pvault1…" value={payee} onChange={(e) => setPayee(e.target.value)} spellCheck={false} />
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
                <label
                  key={t.colorHex}
                  className={`flex cursor-pointer items-center justify-between rounded-xl border px-4 py-3 ${colorHex === t.colorHex ? 'border-teal-600 bg-teal-50/50 ring-2 ring-teal-600/20' : 'border-stone-300 hover:bg-stone-50'}`}
                >
                  <span className="flex items-center gap-3">
                    <input type="radio" name="token" className="accent-teal-700" checked={colorHex === t.colorHex} onChange={() => setColorHex(t.colorHex)} />
                    <Token colorHex={t.colorHex} />
                  </span>
                  <span className="text-sm text-stone-600">{amount(t.balance)} available</span>
                </label>
              ))}
            </div>
          </fieldset>

          <Field label="Amount" hint={token ? `In the smallest unit of ${tokenName(token.colorHex)}.` : undefined}>
            <div className="flex gap-2">
              <Input inputMode="numeric" placeholder="0" value={amountText} onChange={(e) => setAmountText(e.target.value.replace(/[^\d]/g, ''))} />
              <Button variant="secondary" type="button" disabled={!token} onClick={() => token && setAmountText(token.balance.toString())}>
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
              {LENGTHS.map((l) => (
                <Choice key={l.id} active={length === l.id} onClick={() => setLength(l.id)}>
                  {l.label}
                </Choice>
              ))}
            </div>
            {length === 'date' && <Input type="datetime-local" value={endText} onChange={(e) => setEndText(e.target.value)} />}
          </fieldset>
        </Card>

        <div className="space-y-4">
          <Card className="lg:sticky lg:top-6">
            <h2 className="mb-3 font-semibold">Summary</h2>
            <dl className="divide-y divide-stone-100">
              <Row label="Amount">{plan.value ? amount(plan.value) : '—'}</Row>
              <Row label="Token">{token ? <Token colorHex={token.colorHex} /> : '—'}</Row>
              <Row label="Starts">{plan.start ? (startNow ? 'Now' : dateTime(plan.start)) : '—'}</Row>
              <Row label="Ends">{plan.end ? date(plan.end) : '—'}</Row>
              {plan.start !== null && plan.end !== null && plan.end > plan.start && (
                <>
                  <Row label="Length">{duration(plan.end - plan.start)}</Row>
                  {plan.value ? <Row label="Releases about">{amount(perDay(plan.value, plan.start, plan.end))} a day</Row> : null}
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
