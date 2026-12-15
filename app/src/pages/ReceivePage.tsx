// Get paid: the user shares a link (or a QR code) with the payer. The link
// opens New vault in the payer's app with this payment address filled in.
import { useState } from 'react';
import { useApp } from '../app-state';
import { QrCode } from '../components/QrCode';
import { Button, Card, CopyButton, Mono, Notice, PageTitle } from '../components/ui';
import { payLink, shortAddress } from '../midnight/pay-link';
import { myPaymentAddress } from '../midnight/private-vault-api';

export function ReceivePage() {
  const { session, noteKey } = useApp();
  const address = myPaymentAddress(session, noteKey);
  const link = payLink(address);
  const [showFull, setShowFull] = useState(false);
  const [shared, setShared] = useState<string | null>(null);
  const canShare = typeof navigator.share === 'function';

  const share = async () => {
    try {
      await navigator.share({
        title: 'Pay me with Midstream',
        text: 'Open this link to make a private payment vault for me.',
        url: link,
      });
      setShared('Shared.');
    } catch (e) {
      // The user closed the share sheet: nothing to report.
      if ((e as Error).name !== 'AbortError') setShared(`Could not share: ${(e as Error).message}. Copy the link.`);
    }
  };

  return (
    <>
      <PageTitle title="Get paid" subtitle="Get paid privately. Send this link to the person who pays you. It opens the app with your address filled in." />
      <Card>
        <div className="flex flex-col gap-8 sm:flex-row sm:items-start">
          <div className="mx-auto shrink-0 rounded-2xl border border-moss-200 bg-white p-2.5 sm:mx-0">
            <QrCode text={link} label="QR code of your payment link" />
          </div>
          <div className="min-w-0 flex-1 space-y-5">
            <div>
              <p className="text-xs font-medium uppercase tracking-wider text-moss-500">Your payment address</p>
              <div className="mt-2 flex items-center gap-2">
                <p className="font-mono text-2xl" title={address}>
                  {shortAddress(address)}
                </p>
                <CopyIcon text={address} label="Copy the payment address" />
              </div>
            </div>
            <div className="flex flex-wrap gap-2">
              {canShare && (
                <Button size="lg" onClick={() => void share()}>
                  Share link
                </Button>
              )}
              <CopyButton size="lg" text={link} label="Copy link" />
              <CopyButton size="lg" text={address} label="Copy address only" />
            </div>
            {shared && <p className="text-sm text-moss-600">{shared}</p>}
            <p className="text-moss-600">
              The payer can scan the QR code with a phone, or open the link. A payer who uses another app can paste the address.
            </p>
            <button
              className="inline-flex items-center gap-1.5 text-brand-text underline decoration-1 underline-offset-4"
              aria-expanded={showFull}
              onClick={() => setShowFull((x) => !x)}
            >
              {showFull ? 'Hide the full address' : 'Show the full address'}
              <svg
                viewBox="0 0 24 24"
                width="16"
                height="16"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                className={showFull ? 'rotate-180 transition' : 'transition'}
                aria-hidden
              >
                <path d="m6 9 6 6 6-6" />
              </svg>
            </button>
            {showFull && (
              <div className="rounded-xl bg-moss-50 p-3">
                <Mono className="text-xs text-moss-700">{address}</Mono>
              </div>
            )}
          </div>
        </div>
      </Card>
      <ol className="grid gap-4 md:grid-cols-3 md:gap-6">
        <HowTo n={1} title="Share the link">
          Send it in a message or an email. It is safe to share: nobody can take your tokens with it.
        </HowTo>
        <HowTo n={2} title="The payer makes a private vault">
          The vault shows in Private vaults when the payer has made it. Only you and the payer can see the amount and the dates. The payer can stop the vault at any time: then you keep
          what is released, and the payer gets back the rest.
        </HowTo>
        <HowTo n={3} title="Take your tokens" last>
          The tokens release a little at a time. Take what is released whenever you like. They go to your wallet as shielded tokens.
        </HowTo>
      </ol>
      <Notice>
        The address is for this wallet account and your passphrase. With the same wallet and passphrase, the address is the same
        in each browser. Before a payment, the payer sees the start and the end of the address: they can check it with you.
      </Notice>
    </>
  );
}

/**
 * One step. On a wide screen, a line joins the step to the next: dashed from
 * step 1 to step 2 (the payer acts), solid from step 2 to step 3.
 */
const HowTo = ({ n, title, last, children }: { n: number; title: string; last?: boolean; children: React.ReactNode }) => (
  <li className="relative list-none">
    {!last && (
      <span
        aria-hidden
        className={`absolute -right-6 top-1/2 hidden w-6 border-t border-moss-300 md:block ${n === 1 ? 'border-dashed' : ''}`}
      />
    )}
    <Card className="h-full">
      <p className="mb-3 flex h-8 w-8 items-center justify-center rounded-full bg-brand text-sm font-semibold text-brand-ink">{n}</p>
      <h2 className="text-lg font-semibold">{title}</h2>
      <p className="mt-1 text-moss-600">{children}</p>
    </Card>
  </li>
);

/** A small copy button with an icon. */
function CopyIcon({ text, label }: { text: string; label: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className="rounded-lg p-1.5 text-moss-500 hover:bg-moss-100 hover:text-moss-800"
      aria-label={copied ? 'Copied' : label}
      title={copied ? 'Copied' : label}
      onClick={async () => {
        await navigator.clipboard.writeText(text);
        setCopied(true);
        setTimeout(() => setCopied(false), 2000);
      }}
    >
      <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
        {copied ? (
          <path d="M20 6 9 17l-5-5" />
        ) : (
          <>
            <rect x="9" y="9" width="13" height="13" rx="2" />
            <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
          </>
        )}
      </svg>
    </button>
  );
}
