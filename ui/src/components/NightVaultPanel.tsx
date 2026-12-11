// The NIGHT vault: public amounts, times and addresses.
import { useCallback, useEffect, useState } from 'react';
import { ZK_PATH } from '../midnight/contracts';
import { STAR_PER_NIGHT, formatAmount, formatTime, nowSeconds, parseAmount, savedAddress, toUnixSeconds } from '../midnight/common';
import * as api from '../midnight/night-vault-api';
import { loadNoteKey } from '../midnight/note-key';
import { useSession } from '../midnight/session-context';
import { ContractCard } from './ContractCard';
import { callSteps, useTask } from './task';
import { Button, Card, Field, Input, Mono, Notice } from './ui';

const NIGHT_DECIMALS = 6;
const localInput = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
const night = (star: bigint) => `${formatAmount(star, NIGHT_DECIMALS)} NIGHT`;

export function NightVaultPanel() {
  const { session, providersFor } = useSession();
  const [address, setAddress] = useState<string | null>(() => savedAddress.get(session.networkId, 'vaults'));
  // The depositor key comes from the note key, so that the recovery key file
  // also recovers it (docs/AUDIT.md, LP-06).
  const [root, setRoot] = useState<Uint8Array | null | undefined>(undefined);
  const providers = () => providersFor(ZK_PATH.vaults);

  useEffect(() => {
    loadNoteKey(session).then(
      (k) => setRoot(k?.secretKey ?? null),
      () => setRoot(null),
    );
  }, [session]);

  return (
    <div className="space-y-6">
      <Notice>
        NIGHT vault: the amounts, the times and the addresses of each vault are public. Only the depositor key can cancel
        a vault. This key comes from your note key, so the recovery key file (tab "Private vault") also recovers it.
      </Notice>
      {root === null && (
        <Notice kind="warn">Make or restore the note key in the tab "Private vault" first. The NIGHT vault uses it for the depositor key.</Notice>
      )}
      {root && (
        <>
          <ContractCard
            title="NIGHT vault contract"
            name="vaults"
            networkId={session.networkId}
            address={address}
            setAddress={setAddress}
            deploy={async () => api.deployVaults(await providers(), root)}
            join={async (a) => api.joinVaults(await providers(), a, root)}
          />
          {address && <NightVaults address={address} root={root} />}
        </>
      )}
    </div>
  );
}

function NightVaults({ address, root }: { address: string; root: Uint8Array }) {
  const { session, providersFor } = useSession();
  const [vaults, setVaults] = useState<api.NightVault[] | null>(null);
  const [recoverable, setRecoverable] = useState(true);
  const [form, setForm] = useState(() => ({
    payee: '',
    refundTo: session.unshieldedAddress,
    amount: '10',
    start: localInput(new Date()),
    end: localInput(new Date(Date.now() + 3_600_000)),
  }));
  const task = useTask();
  const list = useTask();

  const refresh = useCallback(
    () =>
      list.run('Read the vaults', async () => {
        const p = await providersFor(ZK_PATH.vaults);
        await api.joinVaults(p, address, root);
        setVaults(await api.readVaults(p, address));
        setRecoverable(await api.depositorKeyIsRecoverable(p, address, root));
      }),
    [address, providersFor, root],
  );
  useEffect(() => void refresh(), [refresh]);

  const create = () =>
    task.run('Create the vault', async (progress) => {
      const v = {
        payee: api.userAddress(form.payee, session.networkId),
        refundTo: api.userAddress(form.refundTo, session.networkId),
        amount: parseAmount(form.amount, NIGHT_DECIMALS),
        start: toUnixSeconds(form.start),
        end: toUnixSeconds(form.end),
      };
      progress(`Create the vault. ${callSteps}.`);
      const r = await api.createVault(await providersFor(ZK_PATH.vaults), address, v, progress);
      await refresh();
      return `Vault ${r.id} is created (transaction ${r.txId}).`;
    });

  const act = (kind: 'claim' | 'cancel', id: bigint) =>
    task.run(kind === 'claim' ? `Claim vault ${id}` : `Cancel vault ${id}`, async (progress) => {
      progress(`${kind === 'claim' ? 'Claim' : 'Cancel'} vault ${id}. ${callSteps}.`);
      const p = await providersFor(ZK_PATH.vaults);
      const msg =
        kind === 'claim'
          ? ((r) => `The claim paid ${night(r.paid)} to the payee (transaction ${r.txId}).`)(await api.claim(p, address, id, progress))
          : ((r) => `Vault ${id} is cancelled (transaction ${r.txId}).`)(await api.cancel(p, address, id, progress));
      await refresh();
      return msg;
    });

  const now = nowSeconds();
  return (
    <>
      {!recoverable && (
        <Notice kind="warn">
          This browser has a random depositor key for this contract, from an older version of this tool. The recovery key
          file does not recover it. Do not delete the browser data while you have vaults here that you may want to cancel.
        </Notice>
      )}
      <Card title="Create a vault">
        <div className="grid gap-4 md:grid-cols-2">
          <Field label="Payee" hint="The unshielded address that gets the released NIGHT (mn_addr_…).">
            <Input value={form.payee} onChange={(e) => setForm({ ...form, payee: e.target.value })} />
          </Field>
          <Field label="Refund to" hint="The address that gets the unreleased NIGHT if you cancel. Default: your wallet.">
            <Input value={form.refundTo} onChange={(e) => setForm({ ...form, refundTo: e.target.value })} />
          </Field>
          <Field label="Amount (NIGHT)">
            <Input value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} />
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Start">
              <Input type="datetime-local" value={form.start} onChange={(e) => setForm({ ...form, start: e.target.value })} />
            </Field>
            <Field label="End">
              <Input type="datetime-local" value={form.end} onChange={(e) => setForm({ ...form, end: e.target.value })} />
            </Field>
          </div>
        </div>
        <Button disabled={task.busy || !form.payee} onClick={create}>
          Create vault
        </Button>
        {task.view}
      </Card>

      <Card title="Vaults" actions={<Button variant="secondary" disabled={list.busy} onClick={refresh}>Refresh</Button>}>
        {list.view}
        {vaults && vaults.length === 0 && <p className="text-sm text-slate-500">The contract has no open vaults.</p>}
        {vaults && vaults.length > 0 && (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="text-xs uppercase text-slate-500">
                <tr>
                  <th className="py-2 pr-3">Id</th>
                  <th className="py-2 pr-3">Total</th>
                  <th className="py-2 pr-3">Claimed</th>
                  <th className="py-2 pr-3">Due now</th>
                  <th className="py-2 pr-3">Period</th>
                  <th className="py-2 pr-3">Payee</th>
                  <th className="py-2" />
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {vaults.map(({ id, vault, mine }) => {
                  const due = api.releasedAt(vault, now) - vault.claimed;
                  return (
                    <tr key={id.toString()}>
                      <td className="py-2 pr-3">
                        {id.toString()}
                        {mine && <span className="ml-2 rounded bg-indigo-100 px-1.5 text-xs text-indigo-700">yours</span>}
                      </td>
                      <td className="py-2 pr-3">{night(vault.total)}</td>
                      <td className="py-2 pr-3">{night(vault.claimed)}</td>
                      <td className="py-2 pr-3">{night(due > 0n ? due : 0n)}</td>
                      <td className="py-2 pr-3 text-xs">
                        {formatTime(vault.start)} to {formatTime(vault.end)}
                      </td>
                      <td className="max-w-48 py-2 pr-3">
                        <Mono>{Array.from(vault.payee.bytes.slice(0, 8), (b) => b.toString(16).padStart(2, '0')).join('')}…</Mono>
                      </td>
                      <td className="space-x-2 whitespace-nowrap py-2 text-right">
                        <Button variant="secondary" disabled={task.busy || due <= 0n} onClick={() => act('claim', id)}>
                          Claim
                        </Button>
                        {mine && (
                          <Button variant="danger" disabled={task.busy} onClick={() => act('cancel', id)}>
                            Cancel
                          </Button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        <p className="text-xs text-slate-500">
          Amounts are in NIGHT (1 NIGHT = {STAR_PER_NIGHT.toString()} STAR). A claim pays the payee, and anybody can send it.
        </p>
      </Card>
    </>
  );
}
