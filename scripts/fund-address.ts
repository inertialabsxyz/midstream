// Sends NIGHT from the genesis wallet (Alice) to one unshielded address on
// the local network. Use it to fund a browser wallet, such as Lace, for the UI.
//
//   FUND_ADDR=mn_addr_undeployed1... yarn fund:address
//
// FUND_NIGHT sets the amount in NIGHT (default 20000). The script does not
// register the NIGHT for DUST: only the receiving wallet has the keys to do
// that. In Lace, use "Generate tDUST" after the NIGHT arrives.
// Local network only: the genesis seed is public.

import { inspect } from 'node:util';
import pino from 'pino';
import type { EnvironmentConfiguration } from '@midnight-ntwrk/testkit-js';
import { nativeToken } from '@midnight-ntwrk/midnight-js-protocol/v9';
import { MidnightBech32m, UnshieldedAddress } from '@midnightntwrk/wallet-sdk-address-format';
import { firstValueFrom } from 'rxjs';
import { filter, take, timeout } from 'rxjs/operators';
import { getConfig } from '../src/config.js';
import { buildWallet, syncWallet } from '../src/wallet.js';
import { ALICE_SEED } from '../src/test/wallets.js';

const logger = pino({
  level: process.env['LOG_LEVEL'] ?? 'info',
  transport: { target: 'pino-pretty' },
});

const STAR_PER_NIGHT = 1_000_000n;
const amount = BigInt(process.env['FUND_NIGHT'] ?? '20000') * STAR_PER_NIGHT;
const TIMEOUT_MS = Number(process.env['FUND_TIMEOUT_MS'] ?? 600_000);

const config = getConfig();
if (config.networkId !== 'undeployed') {
  throw new Error(`fund-address is for the local network only, not '${config.networkId}'`);
}
const addr = process.env['FUND_ADDR']?.trim();
if (!addr) throw new Error('Set FUND_ADDR to the unshielded address (mn_addr_undeployed1...)');
// This fails if the address is for a different network.
const receiverAddress = UnshieldedAddress.codec.decode(config.networkId, MidnightBech32m.parse(addr));

const envConfig: EnvironmentConfiguration = { walletNetworkId: config.networkId, ...config };
const alice = await buildWallet(logger, envConfig, { kind: 'seed', value: ALICE_SEED });
try {
  await alice.start(false);
  await syncWallet(logger, alice.wallet, TIMEOUT_MS);
  await firstValueFrom(
    alice.wallet.state().pipe(
      filter((s) => s.dust.availableCoins.length > 0),
      take(1),
      timeout(TIMEOUT_MS),
    ),
  );
  const recipe = await alice.wallet.transferTransaction(
    [{ type: 'unshielded', outputs: [{ type: nativeToken().raw, receiverAddress, amount }] }],
    { ttl: new Date(Date.now() + 30 * 60_000) },
  );
  const signed = await alice.wallet.signRecipe(recipe, alice.unshieldedKeystore.signDataAsync);
  const txId = await alice.wallet.submitTransaction(await alice.wallet.finalizeRecipe(signed));
  logger.info(`Sent ${amount / STAR_PER_NIGHT} NIGHT to ${addr} in tx ${txId}`);
} catch (err) {
  // A SubmissionError hides the node's reason in a nested `cause`: print it all.
  logger.error(`fund-address failed: ${inspect(err, { depth: 10 })}`);
  process.exitCode = 1;
} finally {
  await alice.stop().catch(() => undefined);
}
