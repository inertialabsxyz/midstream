// The midstream browser DApp.
//
// 1. Connect a Midnight wallet (DApp Connector API 4.x) on the network that the user chooses.
// 2. Unlock the private state store with a passphrase.
// 3. Use the NIGHT vault, the private vault and the demo token.
import { useEffect, useState } from 'react';
import type { ConnectedAPI, InitialAPI } from '@midnightntwrk/dapp-connector-api';
import { NightVaultPanel } from './components/NightVaultPanel';
import { PrivateVaultPanel } from './components/PrivateVaultPanel';
import { TokenPanel } from './components/TokenPanel';
import { WalletFunds } from './components/WalletFunds';
import { useTask } from './components/task';
import { Button, Card, Field, Input, Mono, Notice } from './components/ui';
import { checkPassphrase, unlockPrivateState } from './midnight/private-state';
import { DEFAULT_PROOF_SERVER_URL, type ProvingMode, type Session, readSession } from './midnight/providers';
import { SessionProvider } from './midnight/session-context';
import { NETWORKS, connectWallet, defaultNetworkId, findWallets } from './midnight/wallet';

export function App() {
  const [connected, setConnected] = useState<Session | null>(null);
  const [session, setSession] = useState<Session | null>(null);
  const disconnect = () => {
    setSession(null);
    setConnected(null);
  };
  return (
    <div className="mx-auto max-w-6xl space-y-6 px-4 py-8">
      <header className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold">midstream</h1>
          <p className="text-sm text-slate-600">
            Timed vaults on Midnight.{connected && ` Network: ${connected.networkId}`}
          </p>
        </div>
        {connected && (
          <div className="flex items-center gap-3 text-sm">
            <div className="text-right">
              <Mono>{connected.unshieldedAddress}</Mono>
              <WalletFunds api={connected.api} />
            </div>
            <Button variant="secondary" onClick={disconnect}>
              Disconnect
            </Button>
          </div>
        )}
      </header>
      {!connected && <ConnectCard onConnected={setConnected} />}
      {connected && !session && <UnlockCard connected={connected} onUnlocked={setSession} />}
      {session && (
        <SessionProvider session={session}>
          <Main />
        </SessionProvider>
      )}
    </div>
  );
}

function ConnectCard({ onConnected }: { onConnected: (s: Session) => void }) {
  const [wallets, setWallets] = useState<InitialAPI[]>([]);
  const [chosen, setChosen] = useState(0);
  const [networkId, setNetworkId] = useState(defaultNetworkId);
  const [mode, setMode] = useState<ProvingMode>('wallet');
  const [proofServerUrl, setProofServerUrl] = useState(DEFAULT_PROOF_SERVER_URL);
  const task = useTask();

  // A wallet extension can add itself to window.midnight after the page loads.
  useEffect(() => {
    const read = () => setWallets(findWallets());
    read();
    const t = setInterval(read, 500);
    const stop = setTimeout(() => clearInterval(t), 5_000);
    return () => {
      clearInterval(t);
      clearTimeout(stop);
    };
  }, []);

  const connect = () =>
    task.run('Connect the wallet', async (progress) => {
      const w = wallets[chosen];
      if (!w) throw new Error('No Midnight wallet found. Install Lace and set it to the network.');
      progress(`Approve the connection in ${w.name}…`);
      const api: ConnectedAPI = await connectWallet(w, networkId);
      onConnected(await readSession(api, '', { mode, proofServerUrl }));
    });

  return (
    <Card title="Connect a wallet">
      {wallets.length === 0 && (
        <Notice kind="warn">No Midnight wallet (DApp Connector API 4.x) found. Install Lace, then reload the page.</Notice>
      )}
      {wallets.length > 1 && (
        <Notice kind="warn">More than one wallet is installed. Make sure that you choose the correct one.</Notice>
      )}
      {wallets.length > 0 && (
        <Field label="Wallet">
          <select className="w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm" value={chosen} onChange={(e) => setChosen(Number(e.target.value))}>
            {wallets.map((w, i) => (
              <option key={i} value={i}>
                {w.name} ({w.rdns}, API {w.apiVersion})
              </option>
            ))}
          </select>
        </Field>
      )}
      <Field label="Network" hint="Choose the network that is set in the wallet. The wallet refuses a different network.">
        <select className="w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm" value={networkId} onChange={(e) => setNetworkId(e.target.value)}>
          {NETWORKS.map((n) => (
            <option key={n.id} value={n.id}>
              {n.label}
            </option>
          ))}
          {!NETWORKS.some((n) => n.id === networkId) && <option value={networkId}>{networkId}</option>}
        </select>
      </Field>
      <Field
        label="Proofs"
        hint="The proof server gets the vault note and the depositor key. A party that has the note can see the vault and cancel it. With 'The wallet makes the proofs', the wallet sends them to the proof server in its own settings. Use a proof server on your own computer, not a public one."
      >
        <div className="flex flex-wrap gap-4 text-sm">
          <label className="flex items-center gap-2">
            <input type="radio" checked={mode === 'wallet'} onChange={() => setMode('wallet')} /> The wallet makes the proofs
          </label>
          <label className="flex items-center gap-2">
            <input type="radio" checked={mode === 'local'} onChange={() => setMode('local')} /> A local proof server
          </label>
        </div>
      </Field>
      {mode === 'local' && (
        <Field label="Proof server URL" hint="Start one with `make proof-up`.">
          <Input value={proofServerUrl} onChange={(e) => setProofServerUrl(e.target.value)} />
        </Field>
      )}
      <Button disabled={task.busy || wallets.length === 0} onClick={connect}>
        Connect
      </Button>
      {task.view}
    </Card>
  );
}

function UnlockCard({ connected, onUnlocked }: { connected: Session; onUnlocked: (s: Session) => void }) {
  const [passphrase, setPassphrase] = useState('');
  const task = useTask();
  const unlock = () =>
    task.run('Unlock', async () => {
      checkPassphrase(passphrase);
      await unlockPrivateState(connected.coinPublicKey, passphrase);
      onUnlocked({ ...connected, passphrase });
    });
  return (
    <Card title="Unlock the private state">
      <p className="text-sm text-slate-600">
        This browser keeps secrets in an encrypted store: the depositor key of your NIGHT vaults and the note key of the
        private vault. The first time, the passphrase that you type becomes the passphrase of the store for this wallet
        account. It must have 16 or more characters, of 3 types (for example: letters, digits and symbols).
      </p>
      <Notice kind="warn">There is no recovery. If you forget the passphrase or delete the browser data, the store is lost.</Notice>
      <form
        className="flex items-end gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          void unlock();
        }}
      >
        <div className="flex-1">
          <Field label="Passphrase">
            <Input type="password" autoComplete="current-password" value={passphrase} onChange={(e) => setPassphrase(e.target.value)} />
          </Field>
        </div>
        <Button type="submit" disabled={task.busy || passphrase.length === 0}>
          Unlock
        </Button>
      </form>
      {task.view}
    </Card>
  );
}

const TABS = [
  { id: 'night', label: 'NIGHT vault', view: <NightVaultPanel /> },
  { id: 'private', label: 'Private vault', view: <PrivateVaultPanel /> },
  { id: 'token', label: 'Demo token', view: <TokenPanel /> },
] as const;

function Main() {
  const [tab, setTab] = useState<(typeof TABS)[number]['id']>('night');
  return (
    <>
      <nav className="flex gap-1 border-b border-slate-200">
        {TABS.map((t) => (
          <button
            key={t.id}
            className={`-mb-px border-b-2 px-4 py-2 text-sm font-medium ${tab === t.id ? 'border-indigo-600 text-indigo-700' : 'border-transparent text-slate-600 hover:text-slate-900'}`}
            onClick={() => setTab(t.id)}
          >
            {t.label}
          </button>
        ))}
      </nav>
      {TABS.map((t) => (
        <div key={t.id} hidden={tab !== t.id}>
          {t.view}
        </div>
      ))}
    </>
  );
}
