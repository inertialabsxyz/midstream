// "Get test tokens": mints the test token of a test network to the wallet of
// the user (midnight/test-token.ts). It shows nothing on a network without a
// test token, and never on Mainnet.
import { useApp, useTokens } from '../app-state';
import { buildProviders } from '../midnight/providers';
import { TEST_MINT_AMOUNT, TEST_TOKEN_ZK_PATH, mintTestTokens, testToken } from '../midnight/test-token';
import { txSteps, useTask } from './task';
import { Button } from './ui';

/** `onMinted`: called after the mint transaction is on chain (for example, to read the balances again). */
export function TestTokenFaucet({ onMinted }: { onMinted?: () => void }) {
  const { session, acceptedTokens, setAcceptedTokens } = useApp();
  const { fmtWithSymbol } = useTokens();
  const task = useTask();
  const token = testToken(session.networkId);
  if (!token) return null;
  const amount = fmtWithSymbol(token.colorHex, TEST_MINT_AMOUNT);
  const mint = () =>
    task.run(txSteps, async (progress) => {
      const providers = await buildProviders(session, TEST_TOKEN_ZK_PATH);
      await mintTestTokens(session, providers, token, TEST_MINT_AMOUNT, progress);
      // A payee must accept the token to find a vault of it (Settings).
      if (!acceptedTokens.includes(token.colorHex)) setAcceptedTokens([...acceptedTokens, token.colorHex]);
      onMinted?.();
      return `${amount} minted to your wallet. Your wallet shows them after its next sync, in about one minute.`;
    });
  return (
    <div className="space-y-3 rounded-xl border border-dashed border-moss-300 p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium">Test network</p>
          <p className="text-sm text-moss-600">Get {amount} for free, to try the vaults. Test tokens have no value.</p>
        </div>
        <Button variant="secondary" size="sm" busy={task.busy} onClick={() => void mint()}>
          Get test tokens
        </Button>
      </div>
      <p className="text-xs text-moss-500">
        The amount of a mint is public on the chain. Your address is not. The fee is paid in DUST.
      </p>
      {task.view}
    </div>
  );
}
