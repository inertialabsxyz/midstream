// Settings: the contract address (local devnet only), the accepted tokens, the recovery key, the
// proofs, the network.
import { useState } from 'react';
import { useApp, useTokens } from '../app-state';
import { useShieldedBalances } from '../components/balances';
import { shortKey, Token } from '../components/format';
import { TokenEditor } from '../components/TokenEditor';
import { useTask } from '../components/task';
import { Button, Card, Field, Input, Modal, Notice, PageTitle, Row, TextArea } from '../components/ui';
import { contractStateData } from '../midnight/common';
import { addNoteKeys, backupText, parseBackup } from '../midnight/note-key';
import { DEFAULT_PROOF_SERVER_URL, type ProvingMode } from '../midnight/providers';
import { connectAllowed } from '../midnight/csp';
import { ProofDestinationNotice } from '../components/ProofDestination';
import { contractEditable, normalizeContractAddress, parseTokenColors } from '../midnight/settings';
import { networkLabel } from '../midnight/wallet';
import { useTheme, type ThemeChoice } from '../theme';

export function SettingsPage() {
  return (
    <>
      <PageTitle title="Settings" />
      <div className="space-y-6">
        <ContractSettings />
        <AcceptedTokens />
        <TokenNames />
        <RecoveryKey />
        <ProofSettings />
        <Appearance />
        <About />
      </div>
    </>
  );
}

function Appearance() {
  const { choice, setChoice } = useTheme();
  const options: [ThemeChoice, string][] = [
    ['system', 'Same as this computer'],
    ['light', 'Light'],
    ['dark', 'Dark'],
  ];
  return (
    <Section title="Appearance" description="The theme is kept in this browser.">
      <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Theme">
        {options.map(([id, label]) => (
          <button
            key={id}
            role="radio"
            aria-checked={choice === id}
            className={`rounded-xl border px-3.5 py-2 text-sm font-medium ${choice === id ? 'border-brand bg-brand text-brand-ink' : 'border-moss-300 bg-white text-moss-700 hover:bg-moss-50'}`}
            onClick={() => setChoice(id)}
          >
            {label}
          </button>
        ))}
      </div>
    </Section>
  );
}

const Section = ({ title, description, children }: { title: string; description?: string; children: React.ReactNode }) => (
  <Card className="grid gap-6 md:grid-cols-[16rem_1fr]">
    <div>
      <h2 className="font-semibold">{title}</h2>
      {description && <p className="mt-1 text-sm text-moss-600">{description}</p>}
    </div>
    <div className="space-y-4">{children}</div>
  </Card>
);

/** Shown only on the local devnet (contractEditable): a public network uses the contract of the build. */
function ContractSettings() {
  const { session } = useApp();
  return contractEditable(session.networkId) ? <ContractForm /> : null;
}

function ContractForm() {
  const { session, contractAddress, setContractAddress, providers } = useApp();
  const [text, setText] = useState(contractAddress ?? '');
  const task = useTask();
  const save = () =>
    task.run('Checking the contract…', async () => {
      const address = normalizeContractAddress(text);
      // Read the contract, so that a typing error shows now and not later.
      await contractStateData(await providers(), address);
      setContractAddress(address);
      setText(address);
      return 'Saved. The app uses this contract now.';
    });
  return (
    <Section title="Vault contract" description={`The private vault contract on ${networkLabel(session.networkId)}. Your provider gives you this address.`}>
      <Field label="Contract address">
        <Input className="font-mono text-sm" spellCheck={false} placeholder="64 hexadecimal characters" value={text} onChange={(e) => setText(e.target.value)} />
      </Field>
      <div className="flex gap-2">
        <Button busy={task.busy} disabled={!text.trim() || text.trim() === contractAddress} onClick={() => void save()}>
          Save
        </Button>
        {contractAddress && (
          <Button
            variant="ghost"
            onClick={() => {
              setContractAddress(null);
              setText('');
              task.clear();
            }}
          >
            Remove
          </Button>
        )}
      </div>
      {task.view}
    </Section>
  );
}

function TokenNames() {
  const { tokens, info } = useTokens();
  const balances = useShieldedBalances();
  const [editing, setEditing] = useState<string | null>(null);
  // The named tokens, and the tokens in the wallet that have no name yet.
  const colors = [...new Set([...tokens.keys(), ...(balances.tokens ?? []).map((t) => t.colorHex)])];
  return (
    <Section
      title="Token names"
      description="A shielded token has no name on chain. Give each token a name, a symbol and its decimals. The names are kept in this browser."
    >
      {colors.length === 0 && <p className="text-sm text-moss-500">No tokens yet.</p>}
      <ul className="divide-y divide-moss-100">
        {colors.map((c) => {
          const t = info(c);
          return (
            <li key={c} className="flex items-center justify-between gap-3 py-2.5">
              <span className="flex flex-col">
                <Token colorHex={c} showName />
                <span className="text-xs text-moss-500">{t ? `${t.decimals} decimals` : 'No name'}</span>
              </span>
              <Button variant="secondary" size="sm" onClick={() => setEditing(c)}>
                {t ? 'Edit' : 'Name it'}
              </Button>
            </li>
          );
        })}
      </ul>
      <div>
        <Button variant="ghost" onClick={() => setEditing('')}>
          Add a token by its color
        </Button>
      </div>
      <TokenEditor colorHex={editing} sample={balances.tokens?.find((t) => t.colorHex === editing)?.balance} onClose={() => setEditing(null)} />
    </Section>
  );
}

// Anyone can make a vault for you with a token that
// they minted. The app shows a vault in which you are the payee only if its
// token is in this list.
function AcceptedTokens() {
  const { acceptedTokens, setAcceptedTokens, refreshVaults } = useApp();
  const [text, setText] = useState(acceptedTokens.join('\n'));
  const task = useTask();
  const save = () =>
    task.run('Saving…', async () => {
      const colors = parseTokenColors(text);
      setAcceptedTokens(colors);
      setText(colors.join('\n'));
      void refreshVaults();
      return colors.length === 0
        ? 'Saved. With no token, the app finds no vaults.'
        : `Saved. The app shows payee vaults of ${colors.length === 1 ? 'this token' : `these ${colors.length} tokens`} only.`;
    });
  return (
    <Section
      title="Accepted tokens"
      description="A vault in which you are the payee shows only if it holds one of these tokens. Anyone can make a token, so add only tokens that you know."
    >
      {acceptedTokens.length === 0 ? (
        <Notice kind="warn">No token is accepted. The app cannot show your vaults.</Notice>
      ) : (
        <div className="flex flex-wrap gap-3">
          {acceptedTokens.map((c) => (
            <span key={c} title={c}>
              <Token colorHex={c} />
            </span>
          ))}
        </div>
      )}
      <Field label="Token colors" hint="One token color (64 hexadecimal characters) on each line. Your provider gives you these.">
        <TextArea rows={3} className="font-mono text-sm" spellCheck={false} value={text} onChange={(e) => setText(e.target.value)} />
      </Field>
      <Button busy={task.busy} disabled={text.trim() === acceptedTokens.join('\n')} onClick={() => void save()}>
        Save
      </Button>
      {task.view}
    </Section>
  );
}

function RecoveryKey() {
  const { session, noteKeys, setNoteKeys, backedUp, setBackedUp, refreshVaults } = useApp();
  const [restoring, setRestoring] = useState(false);
  const [text, setText] = useState('');
  const task = useTask();

  const download = () => {
    const blob = new Blob([backupText(noteKeys) + '\n'], { type: 'text/plain' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `midstream-recovery-key-${session.coinPublicKey.slice(0, 8)}.txt`;
    a.click();
    URL.revokeObjectURL(url);
    setBackedUp(true);
  };

  const restore = () =>
    task.run('Restoring…', async () => {
      const { keys, added } = await addNoteKeys(session, noteKeys, parseBackup(text));
      setNoteKeys(keys);
      // The file has these keys: the user has a copy of them.
      setBackedUp(true);
      setRestoring(false);
      setText('');
      void refreshVaults();
      return added === 0
        ? 'This browser already has all the keys of this file.'
        : `Added ${added} key${added === 1 ? '' : 's'}. The app now also finds the vaults of ${added === 1 ? 'this key' : 'these keys'}.`;
    });

  return (
    <Section
      title="Recovery key"
      description="Your passphrase makes the key that finds your vaults. In another browser, connect this wallet and type the same passphrase. A recovery key file is an extra copy."
    >
      {noteKeys.extra.length === 0 ? (
        <Notice kind="ok">Your passphrase makes your only key. You can also download a file, as a copy.</Notice>
      ) : backedUp ? (
        <Notice kind="ok">
          You downloaded the recovery key file. It has your passphrase key and {noteKeys.extra.length} older key
          {noteKeys.extra.length === 1 ? '' : 's'}.
        </Notice>
      ) : (
        <Notice kind="warn">
          This browser has {noteKeys.extra.length} older key{noteKeys.extra.length === 1 ? '' : 's'} that your passphrase cannot make
          again. Download the recovery key file.
        </Notice>
      )}
      <Notice kind="info">
        Anybody with this key can see your vaults (amounts, dates and parties). They cannot take your tokens with it.
      </Notice>
      <div className="flex flex-wrap gap-2">
        <Button onClick={download}>Download recovery key</Button>
        <Button variant="secondary" onClick={() => setRestoring(true)}>
          Restore from a file
        </Button>
      </div>
      {task.view}
      <Modal open={restoring} title="Restore a recovery key" onClose={() => setRestoring(false)}>
        <div className="space-y-4">
          <Notice kind="warn">
            The keys in the file are added to this browser. Your passphrase key and your payment address do not change.
          </Notice>
          <Field label="Recovery key file">
            <Input
              type="file"
              accept=".txt,text/plain"
              onChange={async (e) => {
                const f = e.target.files?.[0];
                if (f) setText((await f.text()).trim());
              }}
            />
          </Field>
          <Field label="Or paste the key">
            <TextArea rows={3} spellCheck={false} placeholder="midstream-note-keys-v2:…" value={text} onChange={(e) => setText(e.target.value)} />
          </Field>
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setRestoring(false)}>
              Cancel
            </Button>
            <Button busy={task.busy} disabled={!text.trim()} onClick={() => void restore()}>
              Restore
            </Button>
          </div>
        </div>
      </Modal>
    </Section>
  );
}

function ProofSettings() {
  const { session, setProving } = useApp();
  const [mode, setMode] = useState<ProvingMode>(session.proving.mode);
  const [url, setUrl] = useState(session.proving.proofServerUrl || DEFAULT_PROOF_SERVER_URL);
  const changed = mode !== session.proving.mode || (mode === 'local' && url !== session.proving.proofServerUrl);
  // The Content-Security-Policy blocks other hosts (csp.ts).
  const blocked = mode === 'local' && url.trim() !== '' && !connectAllowed(url);
  return (
    <Section
      title="Private proofs"
      description="Each transaction needs a zero-knowledge proof. The proof server gets your vault note: a party that has the note can see the vault and stop it."
    >
      <div className="space-y-2 text-sm">
        <label className="flex items-start gap-2">
          <input type="radio" className="radio mt-0.5" checked={mode === 'wallet'} onChange={() => setMode('wallet')} />
          <span>
            <span className="font-medium">My wallet makes the proofs</span>
            <span className="block text-moss-500">
              Easiest. The wallet sends your vault note to the proof server in its own settings
              {session.walletProverUri ? (
                <>
                  : <code className="break-all">{session.walletProverUri}</code>.
                </>
              ) : (
                '. This app cannot see which server that is.'
              )}
            </span>
          </span>
        </label>
        <label className="flex items-start gap-2">
          <input type="radio" className="radio mt-0.5" checked={mode === 'local'} onChange={() => setMode('local')} />
          <span>
            <span className="font-medium">A proof server on my computer</span>
            <span className="block text-moss-500">Safest. Your vault note stays on your computer.</span>
          </span>
        </label>
      </div>
      {mode === 'local' && (
        <Field label="Proof server address">
          <Input value={url} onChange={(e) => setUrl(e.target.value)} />
        </Field>
      )}
      {blocked && (
        <Notice kind="warn">
          This site can send proofs only to a proof server on your computer: use localhost or 127.0.0.1. For a different server,
          choose "My wallet makes the proofs".
        </Notice>
      )}
      {!changed && <ProofDestinationNotice />}
      <Button disabled={!changed || blocked} onClick={() => setProving({ mode, proofServerUrl: url })}>
        Save
      </Button>
    </Section>
  );
}

function About() {
  const { session } = useApp();
  return (
    <Section title="Connection">
      <dl className="divide-y divide-moss-100">
        <Row label="Network">{networkLabel(session.networkId)}</Row>
        <Row label="Wallet account">{shortKey(session.coinPublicKey)}</Row>
        <Row label="Indexer">
          <span className="break-all text-sm font-normal">{session.indexerUri}</span>
        </Row>
      </dl>
      <p className="text-sm text-moss-500">To use a different network, change it in your wallet, then lock and connect again.</p>
    </Section>
  );
}

