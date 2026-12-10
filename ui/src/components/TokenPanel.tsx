// The demo shielded token: any user can mint it. Use it to test the private vault.
import { useCallback, useEffect, useState } from 'react';
import { ZK_PATH } from '../midnight/contracts';
import { savedAddress } from '../midnight/common';
import { useSession } from '../midnight/session-context';
import * as token from '../midnight/token-api';
import { ContractCard } from './ContractCard';
import { callSteps, useTask } from './task';
import { Button, Card, Field, Input, Mono, Notice } from './ui';

export function TokenPanel() {
  const { session, providersFor } = useSession();
  const [address, setAddress] = useState<string | null>(() => savedAddress.get(session.networkId, 'demo-token'));
  const providers = () => providersFor(ZK_PATH.demoToken);
  return (
    <div className="space-y-6">
      <Notice>
        The demo token is a shielded test token. Any user can mint it. Use it to fund a private vault on the local devnet or
        on a test network.
      </Notice>
      <ContractCard
        title="Demo token contract"
        name="demo-token"
        networkId={session.networkId}
        address={address}
        setAddress={setAddress}
        deploy={async () => token.deployToken(await providers())}
        join={async (a) => token.joinToken(await providers(), a)}
      />
      {address && <Mint address={address} />}
      <Balances />
    </div>
  );
}

function Mint({ address }: { address: string }) {
  const { session, providersFor } = useSession();
  const [amount, setAmount] = useState('1000000');
  const task = useTask();
  return (
    <Card title="Mint to your wallet">
      <p className="text-sm text-slate-600">
        Token color: <Mono>{token.tokenColorHex(address)}</Mono>
      </p>
      <div className="flex items-end gap-3">
        <Field label="Amount (smallest unit)">
          <Input value={amount} onChange={(e) => setAmount(e.target.value.trim())} />
        </Field>
        <Button
          disabled={task.busy || !/^\d+$/.test(amount)}
          onClick={() =>
            task.run('Mint', async (progress) => {
              progress(`Mint ${amount}. ${callSteps}.`);
              const r = await token.mintToSelf(session, await providersFor(ZK_PATH.demoToken), address, BigInt(amount), progress);
              return `Minted ${amount} (transaction ${r.txId}). The wallet shows the coin after some seconds.`;
            })
          }
        >
          Mint
        </Button>
      </div>
      {task.view}
    </Card>
  );
}

export function Balances() {
  const { session } = useSession();
  const [balances, setBalances] = useState<Record<string, bigint> | null>(null);
  const task = useTask();
  const refresh = useCallback(() => task.run('Read the balances', async () => setBalances(await session.api.getShieldedBalances())), [session, task.run]);
  useEffect(() => void refresh(), [refresh]);
  return (
    <Card title="Shielded balances of your wallet" actions={<Button variant="secondary" disabled={task.busy} onClick={refresh}>Refresh</Button>}>
      {task.view}
      {balances && Object.keys(balances).length === 0 && <p className="text-sm text-slate-500">No shielded tokens.</p>}
      {balances && (
        <ul className="space-y-1 text-sm">
          {Object.entries(balances).map(([color, v]) => (
            <li key={color} className="flex justify-between gap-4">
              <Mono>{color}</Mono>
              <span className="whitespace-nowrap font-medium">{v.toString()}</span>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
