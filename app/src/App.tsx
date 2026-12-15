// midstream: private payments that release over time.
//
// 1. Connect a Midnight wallet (DApp Connector API 4.x).
// 2. Make or type the passphrase. It opens the encrypted store in this
//    browser, and it makes the note key, which finds the vaults of the user on
//    chain. The same wallet and passphrase give the same key in any browser.
// 3. The pages: Vaults, New vault, Get paid, Settings.
import { useEffect, useState } from 'react';
import type { InitialAPI } from '@midnightntwrk/dapp-connector-api';
import { AppStateProvider, useApp } from './app-state';
import { Badge, Button, Card, Field, Input, Notice, NoticeAction, Select } from './components/ui';
import { useTask } from './components/task';
import { shortKey } from './components/format';
import { loadNoteKeys, type NoteKeys } from './midnight/note-key';
import { readPayLink, shortAddress } from './midnight/pay-link';
import { checkPassphrase, storePasswordFromStretched, unlockPrivateState } from './midnight/private-state';
import { noteKeyFromStretched, stretchPassphrase } from '../../contracts/note-key-passphrase.js';
import { hexToBytes } from './midnight/common';
import { DEFAULT_PROOF_SERVER_URL, type Session, readSession } from './midnight/providers';
import { contractEditable, settings } from './midnight/settings';
import { NETWORKS, connectWallet, defaultNetworkId, findWallets, fixedNetworkId, networkLabel } from './midnight/wallet';
import { VaultsPage } from './pages/VaultsPage';
import { NewVaultPage } from './pages/NewVaultPage';
import { ReceivePage } from './pages/ReceivePage';
import { SettingsPage } from './pages/SettingsPage';
import { WalletButton } from './components/WalletPanel';
import { GitHubLink, Logo, ThemeButton, Wordmark } from './components/Brand';
import { PrivacyNote } from './components/Privacy';

export function App() {
  const [connected, setConnected] = useState<Session | null>(null);
  const [unlocked, setUnlocked] = useState<{ session: Session; noteKeys: NoteKeys } | null>(null);
  const signOut = () => {
    setUnlocked(null);
    setConnected(null);
  };

  if (unlocked) {
    return (
      <AppStateProvider
        session={unlocked.session}
        noteKeys={unlocked.noteKeys}
        onSessionChange={(session) => setUnlocked((u) => (u ? { ...u, session } : u))}
      >
        <Shell onSignOut={signOut} />
      </AppStateProvider>
    );
  }
  return (
    <div className="relative flex min-h-screen flex-col items-center justify-center px-4 py-12">
      <div className="absolute right-4 top-4 flex items-center gap-3">
        <GitHubLink />
        <ThemeButton />
      </div>
      <div className="w-full max-w-md space-y-6">
        <Brand />
        {!connected ? (
          <Welcome onConnected={setConnected} />
        ) : (
          <Unlock connected={connected} onUnlocked={(session, noteKeys) => setUnlocked({ session, noteKeys })} onBack={signOut} />
        )}
      </div>
    </div>
  );
}

const Brand = () => (
  <div className="text-center">
    <div className="mb-3 flex justify-center">
      <Logo size={56} />
    </div>
    <h1 className="text-4xl">
      <Wordmark />
    </h1>
    <p className="mt-2 text-moss-600">Private, confidential payments that release a little at a time.</p>
  </div>
);

function Welcome({ onConnected }: { onConnected: (s: Session) => void }) {
  const [wallets, setWallets] = useState<InitialAPI[]>([]);
  const [chosen, setChosen] = useState(0);
  const fixed = fixedNetworkId();
  const [networkId, setNetworkId] = useState(defaultNetworkId);
  const [advanced, setAdvanced] = useState(false);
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
    task.run('Connecting…', async (progress) => {
      const w = wallets[chosen];
      if (!w) throw new Error('No Midnight wallet found. Install a Midnight wallet, such as Lace or 1AM, then reload the page.');
      progress(`Approve the connection in ${w.name}.`);
      const api = await connectWallet(w, networkId);
      const proving = { mode: settings.proving.get(), proofServerUrl: settings.proofServerUrl.get(DEFAULT_PROOF_SERVER_URL) };
      onConnected(await readSession(api, proving));
    });

  const payee = readPayLink();
  return (
    <Card className="space-y-5">
      {payee && (
        <Notice kind="info" title="You opened a payment link">
          Connect your wallet to make a private vault for <span className="font-mono">{shortAddress(payee)}</span>. You choose the amount
          and the dates before anything is sent.
        </Notice>
      )}
      <PrivacyNote />
      <div className="space-y-3 text-sm text-moss-700">
        <Step n={1}>A payer locks shielded tokens in a private vault for a payee.</Step>
        <Step n={2}>The tokens release steadily between a start date and an end date.</Step>
        <Step n={3}>The payee takes what is released at any time. The payer or the payee can stop the vault at any time.</Step>
      </div>
      {wallets.length === 0 ? (
        <Notice kind="warn" title="No wallet found">
          Install a Midnight wallet, such as Lace or 1AM, then reload this page.
        </Notice>
      ) : (
        wallets.length > 1 && (
          <Field label="Wallet" hint="More than one wallet is installed. Choose the one that you use.">
            <Select value={chosen} onChange={(e) => setChosen(Number(e.target.value))}>
              {wallets.map((w, i) => (
                <option key={i} value={i}>
                  {w.name}
                </option>
              ))}
            </Select>
          </Field>
        )
      )}
      {fixed && (
        <Notice kind="info" title={`This app runs on Midnight ${networkLabel(fixed)}`}>
          {fixed === 'mainnet' ? (
            <>Set your wallet to the {networkLabel(fixed)} network before you connect.</>
          ) : (
            <>
              {networkLabel(fixed)} is a test network: its tokens have no value. Set your wallet to the {networkLabel(fixed)}{' '}
              network before you connect.
            </>
          )}
        </Notice>
      )}
      <Button size="lg" className="w-full" busy={task.busy} disabled={wallets.length === 0} onClick={connect}>
        Connect wallet
      </Button>
      {!fixed && (
        <div>
          <button className="text-sm text-moss-500 underline-offset-2 hover:underline" onClick={() => setAdvanced((a) => !a)}>
            {advanced ? 'Hide network' : `Network: ${networkLabel(networkId)}`}
          </button>
          {advanced && (
            <div className="mt-3">
              <Field label="Network" hint="Use the same network as your wallet. The wallet refuses a different network.">
                <Select value={networkId} onChange={(e) => setNetworkId(e.target.value)}>
                  {NETWORKS.map((n) => (
                    <option key={n.id} value={n.id}>
                      {n.label}
                    </option>
                  ))}
                </Select>
              </Field>
            </div>
          )}
        </div>
      )}
      {task.view}
    </Card>
  );
}

const Step = ({ n, children }: { n: number; children: React.ReactNode }) => (
  <p className="flex gap-3">
    <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-brand-soft text-xs font-semibold text-brand-text">{n}</span>
    <span>{children}</span>
  </p>
);

function Unlock({
  connected,
  onUnlocked,
  onBack,
}: {
  connected: Session;
  onUnlocked: (s: Session, k: NoteKeys) => void;
  onBack: () => void;
}) {
  const isNew = !settings.hasStore.get(connected.coinPublicKey);
  const [passphrase, setPassphrase] = useState('');
  const [repeat, setRepeat] = useState('');
  const task = useTask();
  const unlock = () =>
    task.run(isNew ? 'Setting up…' : 'Unlocking…', async () => {
      if (isNew) {
        checkPassphrase(passphrase);
        if (passphrase !== repeat) throw new Error('The two passphrases are not the same.');
      }
      // One Argon2id run (1 to 2 s) gives the note key and the store
      // password. After this, nothing keeps the passphrase: the session
      // holds only the store password.
      const stretched = await stretchPassphrase(passphrase, hexToBytes(connected.coinPublicKey));
      const storePassword = storePasswordFromStretched(stretched);
      const main = noteKeyFromStretched(stretched);
      stretched.fill(0);
      await unlockPrivateState(connected.coinPublicKey, storePassword, passphrase);
      settings.hasStore.set(connected.coinPublicKey);
      const session = { ...connected, storePassword };
      setPassphrase('');
      setRepeat('');
      onUnlocked(session, await loadNoteKeys(session, main));
    });
  return (
    <Card className="space-y-5">
      <div>
        <h2 className="text-lg font-semibold">{isNew ? 'Protect this browser' : 'Welcome back'}</h2>
        <p className="mt-1 text-sm text-moss-600">
          {isNew
            ? 'Your passphrase makes the key that finds your private vaults, and it protects the data in this browser. Use 16 or more characters, with letters, digits and symbols. Used Midstream before with this wallet? Type the same passphrase: it finds your vaults again.'
            : 'Type your passphrase to open your vaults.'}
        </p>
      </div>
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          void unlock();
        }}
      >
        <Field label="Passphrase">
          <Input
            type="password"
            autoFocus
            autoComplete={isNew ? 'new-password' : 'current-password'}
            value={passphrase}
            onChange={(e) => setPassphrase(e.target.value)}
          />
        </Field>
        {isNew && (
          <Field label="Type it again">
            <Input type="password" autoComplete="new-password" value={repeat} onChange={(e) => setRepeat(e.target.value)} />
          </Field>
        )}
        {isNew && (
          <Notice kind="warn">
            Nobody can recover this passphrase. Keep it in a password manager. With this wallet and this passphrase, you can open
            your vaults in any browser.
          </Notice>
        )}
        <Button type="submit" size="lg" className="w-full" busy={task.busy} disabled={passphrase.length === 0}>
          {isNew ? 'Continue' : 'Unlock'}
        </Button>
      </form>
      {task.view}
      <p className="text-center text-xs text-moss-500">
        Wallet account {shortKey(connected.coinPublicKey)} ·{' '}
        <button className="underline-offset-2 hover:underline" onClick={onBack}>
          Use a different wallet
        </button>
      </p>
    </Card>
  );
}

type Page = 'vaults' | 'new' | 'receive' | 'settings';
const PAGES: { id: Page; label: string }[] = [
  { id: 'vaults', label: 'Private vaults' },
  { id: 'new', label: 'New vault' },
  { id: 'receive', label: 'Get paid' },
  { id: 'settings', label: 'Settings' },
];

/** The page from the URL hash, so that the back button of the browser works. */
function usePage(): [Page, (p: Page) => void] {
  const read = (): Page => {
    const h = window.location.hash.slice(1);
    // A payment link (#pay/<address>) opens New vault with the payee filled in.
    if (h.startsWith('pay/')) return 'new';
    return PAGES.some((p) => p.id === h) ? (h as Page) : 'vaults';
  };
  const [page, setPage] = useState<Page>(read);
  useEffect(() => {
    const on = () => setPage(read());
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  return [page, (p) => (window.location.hash = p)];
}

function Shell({ onSignOut }: { onSignOut: () => void }) {
  const [page, go] = usePage();
  const { contractAddress, session } = useApp();
  return (
    <div className="min-h-screen">
      <header className="app-header border-b border-moss-200">
        <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-4 px-4 py-3">
          <div className="flex items-center gap-6">
            <button className="flex items-center gap-2" onClick={() => go('vaults')}>
              <Logo size={32} />
              <Wordmark className="text-xl" />
            </button>
            {session.networkId !== 'mainnet' && (
              <span title="A test network: its tokens have no value.">
                <Badge tone="amber">{networkLabel(session.networkId)}</Badge>
              </span>
            )}
            <nav className="flex gap-1" aria-label="Main">
              {PAGES.map((p) => (
                <button
                  key={p.id}
                  aria-current={page === p.id ? 'page' : undefined}
                  className={`rounded-lg px-3 py-1.5 text-sm font-medium ${page === p.id ? 'bg-nav-active text-nav-active-text' : 'text-moss-600 hover:text-moss-900'}`}
                  onClick={() => go(p.id)}
                >
                  {p.label}
                </button>
              ))}
            </nav>
          </div>
          <div className="flex items-center gap-3">
            <GitHubLink />
            <ThemeButton />
            <WalletButton />
            <Button variant="secondary" size="sm" onClick={onSignOut}>
              Lock
            </Button>
          </div>
        </div>
      </header>
      <main className="mx-auto max-w-5xl space-y-6 px-4 py-8">
        <RecoveryReminder onOpen={() => go('settings')} />
        {/* The payment address does not depend on the contract: Get paid and Settings work without it. */}
        {!contractAddress && (page === 'vaults' || page === 'new') && !contractEditable(session.networkId) ? (
          // A public network: the contract comes from the build (VITE_CONTRACT_ADDRESS), and this build has none.
          <Notice kind="warn" title="Not available on this network">
            <p>This site has no vault contract for {networkLabel(session.networkId)}.</p>
            <p>Connect your wallet on a different network, or ask your provider.</p>
          </Notice>
        ) : !contractAddress && (page === 'vaults' || page === 'new') ? (
          <Notice kind="warn" title="Almost ready" action={<NoticeAction onClick={() => go('settings')}>Open Settings</NoticeAction>}>
            <p>Add the address of the vault contract in Settings. Your provider gives you this address.</p>
            {page === 'new' && readPayLink() && (
              <p className="mt-1">The payment link is kept: open New vault again after you set the contract.</p>
            )}
          </Notice>
        ) : (
          <>
            {page === 'vaults' && <VaultsPage onNew={() => go('new')} onReceive={() => go('receive')} />}
            {page === 'new' && <NewVaultPage onDone={() => go('vaults')} />}
            {page === 'receive' && <ReceivePage />}
            {page === 'settings' && <SettingsPage />}
          </>
        )}
      </main>
    </div>
  );
}

// Only for a key that the passphrase cannot make again (an older or a restored key).
function RecoveryReminder({ onOpen }: { onOpen: () => void }) {
  const { backedUp, noteKeys } = useApp();
  if (backedUp || noteKeys.extra.length === 0) return null;
  return (
    <Notice kind="warn" title="Download your recovery key" action={<NoticeAction onClick={onOpen}>Get the recovery key</NoticeAction>}>
      <p>
        Some of your vaults are found with an older key that is only in this browser. Your passphrase cannot make this key again.
        If you lose the browser data, you cannot find these vaults again.
      </p>
    </Notice>
  );
}
