// Local labels: a name for a vault that only this user sees, in this browser.
//
// The vault name in the sealed note (format 0x03) comes from the payer, and
// both parties see it. A label is the user's own name for the vault. It
// replaces the vault name on this browser only, and it is not on the chain.
// A label can be private ("Rent for flat 2"), so it is in the encrypted
// private state store, not in localStorage.
//
// The key of a label is the vault id: the commitment of the first note (hex).
import { checkVaultName } from '../../../contracts/private-vaults-delivery.js';
import { RESERVED_ADDRESS, openPrivateState } from './private-state';
import type { Session } from './providers';

const LABELS_ID = 'vaultLabels';

/** Vault id (hex) → label. */
export type Labels = Readonly<Record<string, string>>;

type Stored = { labels: Record<string, string> };

const store = (s: Session) => openPrivateState<string, Stored>(s.coinPublicKey, s.storePassword).forContract(RESERVED_ADDRESS);

/** The labels of this wallet account in this browser. */
export async function loadLabels(s: Session): Promise<Labels> {
  const saved = await store(s).get(LABELS_ID);
  return saved && typeof saved.labels === 'object' ? saved.labels : {};
}

/**
 * Sets the label of a vault, or removes it if `label` is empty. The label has
 * the same rules as a vault name (checkVaultName): it throws for a label that
 * is too long or has a control character. Returns the new labels.
 */
export async function saveLabel(s: Session, current: Labels, vaultId: string, label: string): Promise<Labels> {
  const name = checkVaultName(label);
  const next: Record<string, string> = { ...current };
  if (name) next[vaultId] = name;
  else delete next[vaultId];
  await store(s).set(LABELS_ID, { labels: next });
  return next;
}
