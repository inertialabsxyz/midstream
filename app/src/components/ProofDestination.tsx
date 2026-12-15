// Tells the user where the proof inputs go. The proof inputs include the vault
// note, and the note is enough to see a vault and to stop it. Keep this text
// true to the contract (private-vaults.compact: the opening is the authorization).
import { useApp } from '../app-state';
import { proofDestination } from '../midnight/providers';
import { Notice } from './ui';

const RISK = 'A party that has your vault note can see the vault and stop it.';

/**
 * A warning when the proofs can go to another computer. `action`: what the
 * user is about to do, for example "To stop this vault". Shows nothing when the
 * proof server is on this computer.
 */
export function ProofDestinationNotice({ action }: { action?: string }) {
  const { session } = useApp();
  const dest = proofDestination(session.proving, session.walletProverUri);
  if (dest.kind === 'local') return null;
  const lead = action ? `${action}, your` : 'Your';
  return (
    <Notice kind="warn" title="Your vault note goes to a proof server">
      {dest.kind === 'remote' ? (
        <>
          {lead} {session.proving.mode === 'wallet' ? 'wallet sends' : 'browser sends'} the vault note to the proof server at{' '}
          <code className="break-all">{dest.url}</code>. This server is not on your computer. {RISK}
        </>
      ) : (
        <>
          {lead} wallet sends the vault note to the proof server in its own settings. This app cannot see which server that is.{' '}
          {RISK} Make sure that your wallet uses a proof server on your computer, or in Settings, choose "A proof server on my
          computer".
        </>
      )}
    </Notice>
  );
}
