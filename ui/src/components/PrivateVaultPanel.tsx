// The private vault: a vault is a note. The amounts, the times and the
// parties are not on chain. The user finds the vaults from the chain with
// the note key of this browser.
import { useCallback, useEffect, useState } from 'react';
import type { EncryptionKeys } from '../../../contracts/private-vaults-delivery.js';
import { ZK_PATH } from '../midnight/contracts';
import { bytesToHex, formatTime, nowSeconds, savedAddress, toUnixSeconds } from '../midnight/common';
import { backupText, loadNoteKey, newNoteKey, parseBackup, saveNoteKey } from '../midnight/note-key';
import * as pv from '../midnight/private-vault-api';
import { useSession } from '../midnight/session-context';
import { tokenColorHex } from '../midnight/token-api';
import { ContractCard } from './ContractCard';
import { callSteps, useTask } from './task';
import { Button, Card, Field, Input, Mono, Notice } from './ui';

const localInput = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);

export function PrivateVaultPanel() {
  const { session, providersFor } = useSession();
  const [address, setAddress] = useState<string | null>(() => savedAddress.get(session.networkId, 'private-vaults'));
  const [keys, setKeys] = useState<EncryptionKeys | null | undefined>(undefined);
  const providers = () => providersFor(ZK_PATH.privateVaults);

  useEffect(() => {
    loadNoteKey(session).then(setKeys, () => setKeys(null));
  }, [session]);

  return (
    <div className="space-y-6">
      <Notice>
        Private vault: the chain shows only note commitments, nullifiers and sealed notes. The note key of this browser finds
        your vaults. Keep a backup of it.
      </Notice>
      <NoteKeyCard keys={keys} setKeys={setKeys} />
      <ContractCard
        title="Private vault contract"
        name="private-vaults"
        networkId={session.networkId}
        address={address}
        setAddress={setAddress}
        deploy={async () => pv.deployPrivateVaults(await providers())}
        join={async (a) => pv.joinPrivateVaults(await providers(), a)}
      />
      {address && keys && (
        <>
          <CreateVault address={address} keys={keys} />
          <MyVaults address={address} keys={keys} />
        </>
      )}
    </div>
  );
}

function download(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
  const a = Object.assign(document.createElement('a'), { href: url, download: name });
  a.click();
  URL.revokeObjectURL(url);
}

function NoteKeyCard({ keys, setKeys }: { keys: EncryptionKeys | null | undefined; setKeys: (k: EncryptionKeys) => void }) {
  const { session } = useSession();
  const [restore, setRestore] = useState('');
  const [copied, setCopied] = useState(false);
  const task = useTask();
  if (keys === undefined) return null;
  if (keys === null) {
    return (
      <Card title="Note key">
        <p className="text-sm text-slate-600">
          This wallet account has no note key in this browser. Make a new key, or restore the key from a backup.
        </p>
        <Button
          disabled={task.busy}
          onClick={() =>
            task.run('Make a note key', async () => {
              const k = newNoteKey();
              await saveNoteKey(session, k);
              setKeys(k);
            })
          }
        >
          Make a new note key
        </Button>
        <div className="flex items-end gap-3">
          <div className="flex-1">
            <Field label="Restore from a backup">
              <Input value={restore} onChange={(e) => setRestore(e.target.value)} placeholder="midstream-note-key-v1:…" />
            </Field>
          </div>
          <Button
            variant="secondary"
            disabled={task.busy || !restore}
            onClick={() =>
              task.run('Restore the note key', async () => {
                const k = parseBackup(restore);
                await saveNoteKey(session, k);
                setKeys(k);
              })
            }
          >
            Restore
          </Button>
        </div>
        {task.view}
      </Card>
    );
  }
  const addr = pv.myPaymentAddress(session, keys);
  return (
    <Card
      title="Note key and payment address"
      actions={
        <Button variant="secondary" onClick={() => download(`midstream-note-key-${session.networkId}.txt`, backupText(keys))}>
          Download backup
        </Button>
      }
    >
      <Notice kind="warn">
        Download the backup and keep it in a safe place. The browser does not get this key from the wallet. If you delete the
        browser data and have no backup, you cannot find your vaults, and their funds stay locked. Anybody with the backup can
        read the notes of your vaults.
      </Notice>
      <Field label="Your private payment address" hint="Give it to a depositor. It holds your coin key, your note key and your Zswap key.">
        <div className="flex gap-2">
          <Input readOnly value={addr} />
          <Button
            variant="secondary"
            onClick={async () => {
              await navigator.clipboard.writeText(addr);
              setCopied(true);
              setTimeout(() => setCopied(false), 1500);
            }}
          >
            {copied ? 'Copied' : 'Copy'}
          </Button>
        </div>
      </Field>
    </Card>
  );
}

function CreateVault({ address, keys }: { address: string; keys: EncryptionKeys }) {
  const { session, providersFor } = useSession();
  const tokenAddress = savedAddress.get(session.networkId, 'demo-token');
  const [form, setForm] = useState(() => ({
    payee: '',
    color: tokenAddress ? tokenColorHex(tokenAddress) : '',
    amount: '1000',
    start: localInput(new Date()),
    end: localInput(new Date(Date.now() + 3_600_000)),
  }));
  const task = useTask();
  const create = () =>
    task.run('Create the vault', async (progress) => {
      const v = {
        payeeAddress: form.payee,
        colorHex: form.color.trim(),
        amount: /^\d+$/.test(form.amount.trim()) ? BigInt(form.amount.trim()) : -1n,
        start: toUnixSeconds(form.start),
        end: toUnixSeconds(form.end),
      };
      if (!/^[0-9a-fA-F]{64}$/.test(v.colorHex)) throw new Error('The token color is 64 hex characters');
      if (v.amount < 0n) throw new Error('The amount is a whole number in the smallest unit');
      progress(`Create the vault. ${callSteps}.`);
      const r = await pv.createVault(session, await providersFor(ZK_PATH.privateVaults), address, keys, v, progress);
      return `The vault is created (transaction ${r.txId}). Use "Find my vaults" to see it.`;
    });
  return (
    <Card title="Create a vault">
      <div className="grid gap-4 md:grid-cols-2">
        <Field label="Payee payment address" hint="The pvault1… address of the payee. Use your own address to test.">
          <Input value={form.payee} onChange={(e) => setForm({ ...form, payee: e.target.value })} />
        </Field>
        <Field label="Token color" hint="The shielded token to lock (hex). Default: the demo token.">
          <Input value={form.color} onChange={(e) => setForm({ ...form, color: e.target.value })} />
        </Field>
        <Field label="Amount (smallest unit)">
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
      <div className="flex gap-2">
        <Button disabled={task.busy || !form.payee} onClick={create}>
          Create vault
        </Button>
        <Button variant="secondary" disabled={task.busy} onClick={() => setForm({ ...form, payee: pv.myPaymentAddress(session, keys) })}>
          Pay to myself
        </Button>
      </div>
      {task.view}
    </Card>
  );
}

function MyVaults({ address, keys }: { address: string; keys: EncryptionKeys }) {
  const { session, providersFor } = useSession();
  const [vaults, setVaults] = useState<pv.ChainVault[] | null>(null);
  const scan = useTask();
  const task = useTask();
  const find = useCallback(
    () =>
      scan.run('Find my vaults', async (progress) => {
        progress('Scan the inbox of the contract, and follow each vault on the chain…');
        const p = await providersFor(ZK_PATH.privateVaults);
        await pv.joinPrivateVaults(p, address);
        // As a payee, this tool accepts only the demo token that it was set up with (docs/AUDIT.md, LP-03).
        const tokenAddress = savedAddress.get(session.networkId, 'demo-token');
        if (!tokenAddress) throw new Error('Set the demo token first: as a payee, the scan accepts only its token.');
        setVaults(await pv.findVaults(session, p, address, keys, [tokenColorHex(tokenAddress)]));
      }),
    [address, keys, providersFor, scan.run, session],
  );
  useEffect(() => void find(), [find]);

  const act = (kind: 'claim' | 'cancel', v: pv.ChainVault) =>
    task.run(kind === 'claim' ? 'Claim' : 'Cancel', async (progress) => {
      progress(`${kind === 'claim' ? 'Claim' : 'Cancel'}. ${callSteps}.`);
      const p = await providersFor(ZK_PATH.privateVaults);
      const r = await (kind === 'claim' ? pv.claim : pv.cancel)(session, p, address, v, progress);
      await find();
      return `${kind === 'claim' ? 'The claim is' : 'The vault is cancelled and'} done (transaction ${r.txId}).`;
    });

  const now = nowSeconds();
  return (
    <Card title="My vaults" actions={<Button variant="secondary" disabled={scan.busy} onClick={find}>Find my vaults</Button>}>
      {scan.view}
      {task.view}
      {vaults && vaults.length === 0 && <p className="text-sm text-slate-500">The scan found no vaults for your note key.</p>}
      {vaults && vaults.length > 0 && (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="text-xs uppercase text-slate-500">
              <tr>
                <th className="py-2 pr-3">Vault</th>
                <th className="py-2 pr-3">Role</th>
                <th className="py-2 pr-3">Status</th>
                <th className="py-2 pr-3">Total</th>
                <th className="py-2 pr-3">Claimed</th>
                <th className="py-2 pr-3">Due now</th>
                <th className="py-2 pr-3">Period</th>
                <th className="py-2" />
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {vaults.map((v) => {
                const open = v.state.status === 'open' ? v.state : null;
                const n = open?.note ?? v.note;
                const due = open ? pv.releasedAt(n, now) - n.claimed : 0n;
                return (
                  <tr key={bytesToHex(v.commitment)}>
                    <td className="py-2 pr-3">
                      <Mono>{bytesToHex(v.commitment).slice(0, 12)}…</Mono>
                    </td>
                    <td className="py-2 pr-3">{v.role}</td>
                    <td className="py-2 pr-3">
                      {v.state.status}
                      {v.state.claims > 0 && <span className="text-xs text-slate-500"> ({v.state.claims} claims)</span>}
                    </td>
                    <td className="py-2 pr-3">{n.total.toString()}</td>
                    <td className="py-2 pr-3">{open ? n.claimed.toString() : '–'}</td>
                    <td className="py-2 pr-3">{open ? (due > 0n ? due : 0n).toString() : '–'}</td>
                    <td className="py-2 pr-3 text-xs">
                      {formatTime(n.start)} to {formatTime(n.end)}
                    </td>
                    <td className="space-x-2 whitespace-nowrap py-2 text-right">
                      {open && (
                        <>
                          <Button
                            variant="secondary"
                            disabled={task.busy || due <= 0n || pv.missingZswapKey(session, v, 'claim')}
                            onClick={() => act('claim', v)}
                          >
                            Claim
                          </Button>
                          <Button variant="danger" disabled={task.busy || pv.missingZswapKey(session, v, 'cancel')} onClick={() => act('cancel', v)}>
                            Cancel
                          </Button>
                        </>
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
        A claim pays what is due to the payee. A cancel pays what is due to the payee and the rest to the depositor. The
        depositor and the payee can both claim and cancel.
      </p>
    </Card>
  );
}
