// The payment address of the user. A payer needs it to make a vault.
import { useApp } from '../app-state';
import { Card, CopyButton, Mono, Notice, PageTitle } from '../components/ui';
import { myPaymentAddress } from '../midnight/private-vault-api';

export function ReceivePage() {
  const { session, noteKey } = useApp();
  const address = myPaymentAddress(session, noteKey);
  return (
    <>
      <PageTitle title="Get paid" subtitle="Give this payment address to the person who pays you." />
      <Card className="space-y-4">
        <div className="rounded-xl bg-stone-50 p-4">
          <Mono className="text-stone-800">{address}</Mono>
        </div>
        <div className="flex flex-wrap gap-2">
          <CopyButton text={address} label="Copy address" />
        </div>
      </Card>
      <div className="grid gap-4 md:grid-cols-3">
        <HowTo n={1} title="Share the address">
          Send it to the payer in a message or an email. It is safe to share: it cannot be used to take your tokens.
        </HowTo>
        <HowTo n={2} title="The payer makes a vault">
          The vault shows in Vaults when the payer has made it. Only you and the payer can see it.
        </HowTo>
        <HowTo n={3} title="Take your tokens">
          The tokens release a little at a time. Take what is released whenever you like.
        </HowTo>
      </div>
      <Notice>
        The address is for this wallet account and the recovery key of this browser. If you restore a different recovery key,
        your address changes.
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
