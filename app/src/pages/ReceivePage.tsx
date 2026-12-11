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
        title: 'Pay me with midstream',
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
      <PageTitle title="Get paid" subtitle="Send this link to the person who pays you. It opens the app with your address filled in." />
      <Card>
        <div className="flex flex-col gap-6 sm:flex-row sm:items-start">
          <div className="mx-auto shrink-0 rounded-xl border border-stone-200 p-2 sm:mx-0">
            <QrCode text={link} label="QR code of your payment link" />
          </div>
          <div className="min-w-0 flex-1 space-y-4">
            <div>
              <p className="text-sm text-stone-500">Your payment address</p>
              <p className="mt-1 font-mono text-lg" title={address}>
                {shortAddress(address)}
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              {canShare && <Button onClick={() => void share()}>Share link</Button>}
              <CopyButton text={link} label="Copy link" />
              <CopyButton text={address} label="Copy address only" />
            </div>
            {shared && <p className="text-sm text-stone-600">{shared}</p>}
            <p className="text-sm text-stone-600">
              The payer can scan the QR code with a phone, or open the link. A payer who uses another app can paste the address.
            </p>
            <button className="text-sm text-teal-800 hover:underline" aria-expanded={showFull} onClick={() => setShowFull((x) => !x)}>
              {showFull ? 'Hide the full address' : 'Show the full address'}
            </button>
            {showFull && (
              <div className="rounded-xl bg-stone-50 p-3">
                <Mono className="text-xs text-stone-700">{address}</Mono>
              </div>
            )}
          </div>
        </div>
      </Card>
      <div className="grid gap-4 md:grid-cols-3">
        <HowTo n={1} title="Share the link">
          Send it in a message or an email. It is safe to share: nobody can take your tokens with it.
        </HowTo>
        <HowTo n={2} title="The payer makes a vault">
          The vault shows in Vaults when the payer has made it. Only you and the payer can see it.
        </HowTo>
        <HowTo n={3} title="Take your tokens">
          The tokens release a little at a time. Take what is released whenever you like.
        </HowTo>
      </div>
      <Notice>
        The address is for this wallet account and your passphrase. With the same wallet and passphrase, the address is the same
        in each browser. Before a payment, the payer sees the start and the end of the address: they can check it with you.
      </Notice>
    </>
  );
}

const HowTo = ({ n, title, children }: { n: number; title: string; children: React.ReactNode }) => (
  <Card>
    <p className="mb-2 flex h-7 w-7 items-center justify-center rounded-full bg-teal-50 text-sm font-semibold text-teal-800">{n}</p>
    <h2 className="font-semibold">{title}</h2>
    <p className="mt-1 text-sm text-stone-600">{children}</p>
  </Card>
);
