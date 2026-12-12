// The privacy marks of the app. Keep the text true to
// docs/private-vault/THREAT-MODEL.md: the token type can be visible on the chain.

/** A small lock icon and the word "Private". */
export function PrivateMark() {
  return (
    <span className="inline-flex items-center gap-1 font-medium text-brand-text">
      <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
        <rect x="4" y="11" width="16" height="10" rx="2" />
        <path d="M8 11V7a4 4 0 0 1 8 0v4" />
      </svg>
      Private ·
    </span>
  );
}

/** What the chain shows, and what it keeps private. Keep this true to docs/private-vault/THREAT-MODEL.md. */
export function PrivacyNote() {
  return (
    <div className="mb-6 flex items-start gap-3 rounded-2xl border border-moss-200 bg-moss-50/60 px-4 py-3 text-sm text-moss-700">
      <svg className="mt-0.5 shrink-0 text-brand-text" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
        <path d="M12 3 4 6v6c0 5 3.5 8 8 9 4.5-1 8-4 8-9V6z" />
      </svg>
      <p>
        <span className="font-semibold text-moss-900">Private by design.</span> Each vault holds a shielded token. The public chain
        shows only encrypted data and zero-knowledge proofs: not the amounts, not the payer or payee, not the dates. The token
        type can be visible.
      </p>
    </div>
  );
}
