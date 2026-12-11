// Several payees: a group of vaults (one vault and one transaction for each
// payee), with the same token, the same start and end, and the same name.
//
// There is no group on the chain. Each vault is a normal vault, and each
// payee sees only their own vault. The payer's app shows the vaults with the
// same name, token, start and end as one group (groupVaults).
//
// The transactions go one after the other. After each one, the wallet must
// see its change coin before it can pay the next vault. Thus the app waits
// until the wallet shows enough of the token. If a transaction fails, the
// vaults that are made stay. The caller keeps the payees that are left, and
// can try again with the same start and end.
import type { EncryptionKeys } from '../../../contracts/private-vaults-delivery.js';
import type { AnyProviders, Progress } from './common';
import { createVault } from './private-vault-api';
import type { Session } from './providers';
import type { VaultView } from './vault-view';

/** The largest number of payees in one group: each one is a proof and an approval in the wallet. */
export const MAX_PAYEES = 10;

export type GroupPayee = { payeeAddress: string; amount: bigint };

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Waits until the wallet shows `needed` or more of the token, for not more
 * than `timeoutMs`. After the timeout it continues: the wallet then gives
 * the error if the funds are not there.
 */
async function waitForFunds(s: Session, colorHex: string, needed: bigint, progress: Progress, timeoutMs = 120_000): Promise<void> {
  const until = Date.now() + timeoutMs;
  for (;;) {
    let have = 0n;
    try {
      const b = await s.api.getShieldedBalances();
      for (const [c, v] of Object.entries(b)) if (c.toLowerCase() === colorHex.toLowerCase()) have += v;
    } catch {
      return;
    }
    if (have >= needed || Date.now() > until) return;
    progress('Waiting for the wallet to see the change of the last transaction…');
    await sleep(3_000);
  }
}

/**
 * Makes one vault for each payee, in sequence. Calls `onMade(i)` after vault
 * `i` is made. Throws at the first failure: the vaults before it are made.
 */
export async function createVaultGroup(
  s: Session,
  providers: AnyProviders,
  address: string,
  keys: EncryptionKeys,
  g: { colorHex: string; start: bigint; end: bigint; name: string; payees: GroupPayee[] },
  progress: Progress,
  onMade: (index: number) => void,
): Promise<void> {
  const n = g.payees.length;
  for (let i = 0; i < n; i++) {
    const step: Progress = n === 1 ? progress : (m) => progress(`Vault ${i + 1} of ${n}: ${m}`);
    if (i > 0) {
      const left = g.payees.slice(i).reduce((a, p) => a + p.amount, 0n);
      await waitForFunds(s, g.colorHex, left, step);
      step('Preparing a private proof. Then approve the transaction in your wallet.');
    }
    const p = g.payees[i]!;
    await createVault(s, providers, address, keys, { payeeAddress: p.payeeAddress, colorHex: g.colorHex, amount: p.amount, start: g.start, end: g.end, name: g.name }, step);
    onMade(i);
  }
}

/** A vault alone, or a group of the payer's vaults with the same name, token, start and end. */
export type ListItem = { kind: 'vault'; v: VaultView } | { kind: 'group'; key: string; name: string; vaults: VaultView[] };

const groupKey = (v: VaultView): string | null =>
  v.role === 'depositor' && v.name ? JSON.stringify([v.name, v.colorHex, String(v.start), String(v.end)]) : null;

/**
 * Puts the payer's vaults with the same name, token, start and end in one
 * group (2 vaults or more). A group takes the place of its first vault in
 * the list. Vaults without a name, and vaults in which the user is the
 * payee, are never in a group.
 */
export function groupVaults(list: VaultView[]): ListItem[] {
  const members = new Map<string, VaultView[]>();
  for (const v of list) {
    const k = groupKey(v);
    if (k) members.set(k, [...(members.get(k) ?? []), v]);
  }
  const out: ListItem[] = [];
  const placed = new Set<string>();
  for (const v of list) {
    const k = groupKey(v);
    const group = k ? members.get(k)! : [];
    if (k && group.length > 1) {
      if (!placed.has(k)) {
        placed.add(k);
        out.push({ kind: 'group', key: k, name: v.name!, vaults: group });
      }
    } else out.push({ kind: 'vault', v });
  }
  return out;
}
