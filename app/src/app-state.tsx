// The state that all pages share after the user unlocks: the wallet session,
// the note key, the contract address, the vaults of the user and the names of
// the tokens.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { EncryptionKeys } from '../../contracts/private-vaults-delivery.js';
import type { ChainVault } from '../../src/private-vault-scan.js';
import { allKeys, type NoteKeys } from './midnight/note-key';
import type { AnyProviders } from './midnight/common';
import { ZK_PATH } from './midnight/contracts';
import { findVaults, joinPrivateVaults } from './midnight/private-vault-api';
import { buildProviders, type Session } from './midnight/providers';
import { settings } from './midnight/settings';
import { loadTokens, saveTokens, formatUnits, parseUnits, type TokenInfo } from './midnight/tokens';
import { loadLabels, saveLabel, type Labels } from './midnight/vault-labels';
import { toViews, type VaultView } from './midnight/vault-view';
import { errorText } from './midnight/wallet';
import { usePoll } from './components/poll';

/** The vault list is read again from the chain at this interval, while the tab is visible. */
const VAULT_POLL_MS = 30_000;

type VaultsState = { list: VaultView[] | null; loading: boolean; error: string | null; at: number | null };

type Ctx = {
  session: Session;
  /** Changes the proof settings of the session (Settings page). */
  setProving: (p: Session['proving']) => void;
  /** True after the user downloaded the recovery key of this wallet account. */
  backedUp: boolean;
  setBackedUp: (done: boolean) => void;
  /** The main note key (from the passphrase): the payment address and new vaults use it. */
  noteKey: EncryptionKeys;
  /** The main key and the extra keys. The vault scan uses all of them. */
  noteKeys: NoteKeys;
  setNoteKeys: (k: NoteKeys) => void;
  contractAddress: string | null;
  setContractAddress: (a: string | null) => void;
  /** The token colors (hex) that the user accepts as a payee (Settings). */
  acceptedTokens: string[];
  setAcceptedTokens: (colors: string[]) => void;
  /** The providers for the private vault contract. */
  providers: () => Promise<AnyProviders>;
  /** The providers, after a check that the contract exists and the private state is ready. */
  contractProviders: () => Promise<{ providers: AnyProviders; address: string }>;
  vaults: VaultsState;
  /** Reads the vaults from the chain. `quiet`: do not show the loading state (a read by the timer). */
  refreshVaults: (opts?: { quiet?: boolean }) => Promise<void>;
  /** The user's own names for vaults (this browser only), by vault id. */
  labels: Labels;
  /** Sets a label, or removes it with an empty text. Throws for a label that is not valid. */
  setLabel: (vaultId: string, label: string) => Promise<void>;
};

const AppContext = createContext<Ctx | null>(null);

export function AppStateProvider({
  session,
  noteKeys: initialKeys,
  onSessionChange,
  children,
}: {
  session: Session;
  noteKeys: NoteKeys;
  onSessionChange: (s: Session) => void;
  children: ReactNode;
}) {
  const [backedUp, setBackedUpState] = useState(() => settings.backedUp.get(session.coinPublicKey));
  const setBackedUp = useCallback(
    (done: boolean) => {
      settings.backedUp.set(session.coinPublicKey, done);
      setBackedUpState(done);
    },
    [session.coinPublicKey],
  );
  const setProving = useCallback(
    (proving: Session['proving']) => {
      settings.proving.set(proving.mode);
      settings.proofServerUrl.set(proving.proofServerUrl);
      onSessionChange({ ...session, proving });
    },
    [session, onSessionChange],
  );
  const [noteKeys, setNoteKeys] = useState(initialKeys);
  const noteKey = noteKeys.main;
  const [contractAddress, setAddress] = useState(() => settings.contractAddress.get(session.networkId));
  const [acceptedTokens, setTokens] = useState(() => settings.acceptedTokens.get(session.networkId));
  const [vaults, setVaults] = useState<VaultsState>({ list: null, loading: false, error: null, at: null });
  const [labels, setLabels] = useState<Labels>({});
  useEffect(() => {
    let live = true;
    loadLabels(session)
      .then((l) => live && setLabels(l))
      .catch((e) => console.error('Could not read the vault labels', e));
    return () => {
      live = false;
    };
  }, [session]);
  const labelsRef = useRef(labels);
  labelsRef.current = labels;
  const setLabel = useCallback(
    async (vaultId: string, label: string) => {
      const next = await saveLabel(session, labelsRef.current, vaultId, label);
      labelsRef.current = next;
      setLabels(next);
    },
    [session],
  );

  // One set of providers for each session (a new session after a change of the proof settings).
  const providersRef = useRef<{ session: Session; p: Promise<AnyProviders> } | null>(null);
  const providers = useCallback(() => {
    if (providersRef.current?.session !== session) {
      const p = buildProviders(session, ZK_PATH);
      const entry = { session, p };
      p.catch(() => {
        if (providersRef.current === entry) providersRef.current = null;
      });
      providersRef.current = entry;
    }
    return providersRef.current.p;
  }, [session]);

  const setContractAddress = useCallback(
    (a: string | null) => {
      settings.contractAddress.set(session.networkId, a);
      setAddress(a);
      setVaults({ list: null, loading: false, error: null, at: null });
    },
    [session.networkId],
  );

  const setAcceptedTokens = useCallback(
    (colors: string[]) => {
      settings.acceptedTokens.set(session.networkId, colors);
      setTokens(colors);
    },
    [session.networkId],
  );

  const contractProviders = useCallback(async () => {
    if (!contractAddress) throw new Error('Set the contract address in Settings first.');
    const p = await providers();
    await joinPrivateVaults(p, contractAddress);
    return { providers: p, address: contractAddress };
  }, [contractAddress, providers]);

  // A scan reads the whole contract. Only the newest call updates the state.
  const scanId = useRef(0);
  const refreshVaults = useCallback(async ({ quiet = false }: { quiet?: boolean } = {}) => {
    if (!contractAddress) return;
    const id = ++scanId.current;
    if (acceptedTokens.length === 0) {
      setVaults({ list: null, loading: false, error: 'Choose the tokens that you accept as a payee in Settings. Then the app can find your vaults.', at: null });
      return;
    }
    if (!quiet) setVaults((v) => ({ ...v, loading: true, error: null }));
    try {
      const p = await providers();
      // One scan for each key. A vault that two keys find (one in each role) shows one time, as "both".
      const found: ChainVault[] = [];
      for (const k of allKeys(noteKeys)) found.push(...(await findVaults(session, p, contractAddress, k, acceptedTokens)));
      if (id === scanId.current) setVaults({ list: toViews(session, found), loading: false, error: null, at: Date.now() });
    } catch (e) {
      console.error(e);
      if (id === scanId.current) setVaults((v) => ({ ...v, loading: false, error: errorText(e) }));
    }
  }, [contractAddress, providers, session, noteKeys, acceptedTokens]);

  useEffect(() => {
    void refreshVaults();
  }, [refreshVaults]);
  // New vaults, and claims or stops by the other party, show without a click.
  usePoll(() => refreshVaults({ quiet: true }), VAULT_POLL_MS, !!contractAddress);

  const value = useMemo<Ctx>(
    () => ({
      session,
      setProving,
      backedUp,
      setBackedUp,
      noteKey,
      noteKeys,
      setNoteKeys,
      contractAddress,
      setContractAddress,
      acceptedTokens,
      setAcceptedTokens,
      providers,
      contractProviders,
      vaults,
      refreshVaults,
      labels,
      setLabel,
    }),
    [
      session,
      setProving,
      backedUp,
      setBackedUp,
      noteKey,
      noteKeys,
      contractAddress,
      setContractAddress,
      acceptedTokens,
      setAcceptedTokens,
      providers,
      contractProviders,
      vaults,
      refreshVaults,
      labels,
      setLabel,
    ],
  );
  return (
    <AppContext.Provider value={value}>
      <TokensProvider networkId={session.networkId}>{children}</TokensProvider>
    </AppContext.Provider>
  );
}

type TokensCtx = {
  tokens: Map<string, TokenInfo>;
  setToken: (t: TokenInfo) => void;
  removeToken: (colorHex: string) => void;
  info: (colorHex: string) => TokenInfo | undefined;
  /** The symbol of the token, or "Token 4f9a1c" if it has no name. */
  label: (colorHex: string) => string;
  decimals: (colorHex: string) => number;
  /** An amount in the units of the token, without the symbol. */
  fmt: (colorHex: string, v: bigint, maxFraction?: number) => string;
  /** An amount with the symbol: "12.5 USDx". */
  fmtWithSymbol: (colorHex: string, v: bigint, maxFraction?: number) => string;
  /** Reads an amount that the user typed, in the units of the token. Null if it is not valid. */
  parse: (colorHex: string, text: string) => bigint | null;
};

const TokensContext = createContext<TokensCtx | null>(null);

function TokensProvider({ networkId, children }: { networkId: string; children: ReactNode }) {
  const [tokens, setTokens] = useState(() => loadTokens(networkId));
  useEffect(() => setTokens(loadTokens(networkId)), [networkId]);
  const value = useMemo<TokensCtx>(() => {
    const update = (f: (m: Map<string, TokenInfo>) => void) =>
      setTokens((old) => {
        const m = new Map(old);
        f(m);
        saveTokens(networkId, m);
        return m;
      });
    const info = (c: string) => tokens.get(c.toLowerCase());
    const decimals = (c: string) => info(c)?.decimals ?? 0;
    const label = (c: string) => info(c)?.symbol ?? `Token ${c.slice(0, 6)}`;
    const fmt = (c: string, v: bigint, maxFraction?: number) => formatUnits(v, decimals(c), maxFraction ?? decimals(c));
    return {
      tokens,
      setToken: (t) => update((m) => m.set(t.colorHex.toLowerCase(), { ...t, colorHex: t.colorHex.toLowerCase() })),
      removeToken: (c) => update((m) => m.delete(c.toLowerCase())),
      info,
      label,
      decimals,
      fmt,
      fmtWithSymbol: (c, v, maxFraction) => `${fmt(c, v, maxFraction)} ${label(c)}`,
      parse: (c, text) => parseUnits(text, decimals(c)),
    };
  }, [tokens, networkId]);
  return <TokensContext.Provider value={value}>{children}</TokensContext.Provider>;
}

export function useTokens(): TokensCtx {
  const c = useContext(TokensContext);
  if (!c) throw new Error('useTokens is used outside AppStateProvider');
  return c;
}

export function useApp(): Ctx {
  const c = useContext(AppContext);
  if (!c) throw new Error('useApp is used outside AppStateProvider');
  return c;
}
