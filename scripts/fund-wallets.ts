// Funds the three private vault test wallets (depositor, payee, outsider) on
// the local network.
//
// 1. Alice (the genesis wallet) sends NIGHT to each wallet that has no NIGHT.
//    One transaction holds all the outputs.
// 2. Each wallet registers its NIGHT for DUST generation, to its own DUST
//    address. The registration pays its fee from the DUST that the NIGHT made
//    before, so the script waits for that DUST first.
// 3. The script waits until each wallet has a spendable DUST coin, and a DUST
//    balance of FUND_MIN_DUST SPECK or more (default 2 DUST). A new
//    registration starts with less DUST than a contract deploy costs, and
//    the balance increases with time.
//
// You can run it again. A wallet that has DUST already is not changed.
// Local network only: the seeds are public.
//
// Sources:
//   https://docs.midnight.network/guides/node-server-wallet#funding-the-wallet-on-the-local-network
//   https://github.com/midnightntwrk/midnight-examples/blob/main/packages/fast-sync/src/local-funding.ts

import pino from 'pino';
import type { EnvironmentConfiguration } from '@midnight-ntwrk/testkit-js';
import { nativeToken } from '@midnight-ntwrk/midnight-js-protocol/v9';
import type { FacadeState } from '@midnightntwrk/wallet-sdk-facade';
import { firstValueFrom, throwError } from 'rxjs';
import { filter, take, timeout } from 'rxjs/operators';
import { getConfig } from '../src/config.js';
import { buildWallet, syncWallet, type MidnightWalletProvider } from '../src/wallet.js';
import { ALICE_SEED, TEST_WALLETS, type TestWalletName } from '../src/test/wallets.js';

const logger = pino({
  level: process.env['LOG_LEVEL'] ?? 'info',
  transport: { target: 'pino-pretty' },
});

const STAR_PER_NIGHT = 1_000_000n;
// DUST generation is proportional to the NIGHT held. 1,000 NIGHT makes about
// 0.25 DUST in 30 s: too slow for `make test` on a new network, where the
// private vault suite submits more than 25 transactions. 20,000 NIGHT makes
// about 5 DUST in 30 s (measured 2026-12-10).
const NIGHT_PER_WALLET = BigInt(process.env['FUND_NIGHT'] ?? '20000') * STAR_PER_NIGHT;
const TIMEOUT_MS = Number(process.env['FUND_TIMEOUT_MS'] ?? 600_000);
const SPECK_PER_DUST = 1_000_000_000_000_000n;
const MIN_DUST = BigInt(process.env['FUND_MIN_DUST'] ?? String(2n * SPECK_PER_DUST));
const POLL_MS = 5_000;
const ttl = () => new Date(Date.now() + 30 * 60_000);

const config = getConfig();
if (config.networkId !== 'undeployed') {
  throw new Error(`fund-wallets is for the local network only, not '${config.networkId}'`);
}
const envConfig: EnvironmentConfiguration = { walletNetworkId: config.networkId, ...config };

const night = nativeToken().raw;
const nightCoins = (s: FacadeState) =>
  s.unshielded.availableCoins.filter((c) => c.utxo.type === night);

/** Waits until `pred` is true for the wallet state, or fails after TIMEOUT_MS. */
function waitFor(w: MidnightWalletProvider, what: string, pred: (s: FacadeState) => boolean) {
  return firstValueFrom(
    w.wallet.state().pipe(
      filter(pred),
      take(1),
      timeout({
        each: TIMEOUT_MS,
        with: () => throwError(() => new Error(`${what}: not done within ${TIMEOUT_MS} ms`)),
      }),
    ),
  );
}

/**
 * Waits until the wallet has a DUST balance of MIN_DUST or more. The balance
 * increases with time, but the wallet state does not change, so this polls.
 */
async function waitForDustBalance(label: string, w: MidnightWalletProvider): Promise<FacadeState> {
  const deadline = Date.now() + TIMEOUT_MS;
  let lastLog = 0;
  for (;;) {
    const s = await w.wallet.waitForSyncedState();
    const balance = s.dust.balance(new Date());
    if (s.dust.availableCoins.length > 0 && balance >= MIN_DUST) return s;
    if (Date.now() >= deadline) {
      throw new Error(`${label}: DUST balance is ${balance} SPECK, not ${MIN_DUST}, after ${TIMEOUT_MS} ms`);
    }
    if (Date.now() - lastLog >= 30_000) {
      logger.info(`${label}: wait for ${MIN_DUST} SPECK DUST (now ${balance})`);
      lastLog = Date.now();
    }
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
}

const opened: MidnightWalletProvider[] = [];

async function open(label: string, seed: string): Promise<MidnightWalletProvider> {
  const w = await buildWallet(logger, envConfig, { kind: 'seed', value: seed });
  opened.push(w);
  await w.start(false);
  await syncWallet(logger, w.wallet, TIMEOUT_MS);
  logger.info(`${label}: synced`);
  return w;
}

async function registerForDust(label: string, w: MidnightWalletProvider): Promise<void> {
  const state = await w.wallet.waitForSyncedState();
  const unregistered = nightCoins(state).filter((c) => c.meta.registeredForDustGeneration === false);
  if (unregistered.length === 0) {
    logger.info(`${label}: NIGHT is registered for DUST already`);
    return;
  }
  const { fee } = await w.wallet.estimateRegistration(unregistered);
  logger.info(`${label}: wait for ${fee} SPECK of generated DUST to pay the registration fee`);
  await w.wallet.waitForGeneratedDust(unregistered, fee, { timeoutMs: TIMEOUT_MS });
  const recipe = await w.wallet.registerNightUtxosForDustGeneration(
    unregistered,
    w.unshieldedKeystore.getPublicKey(),
    w.unshieldedKeystore.signDataAsync,
  );
  const txId = await w.wallet.submitTransaction(await w.wallet.finalizeRecipe(recipe));
  logger.info(`${label}: DUST registration tx ${txId}`);
}

try {
  const alice = await open('alice', ALICE_SEED);
  const wallets = {} as Record<TestWalletName, MidnightWalletProvider>;
  for (const [name, seed] of Object.entries(TEST_WALLETS) as [TestWalletName, string][]) {
    wallets[name] = await open(name, seed);
  }

  // 1. Send NIGHT to each wallet that has none, in one transaction.
  const unfunded: TestWalletName[] = [];
  for (const name of Object.keys(wallets) as TestWalletName[]) {
    if (nightCoins(await wallets[name].wallet.waitForSyncedState()).length === 0) unfunded.push(name);
  }
  if (unfunded.length > 0) {
    await waitFor(alice, 'alice DUST', (s) => s.dust.availableCoins.length > 0);
    const outputs = await Promise.all(
      unfunded.map(async (name) => ({
        type: night,
        receiverAddress: await wallets[name].wallet.unshielded.getAddress(),
        amount: NIGHT_PER_WALLET,
      })),
    );
    const recipe = await alice.wallet.transferTransaction([{ type: 'unshielded', outputs }], { ttl: ttl() });
    const signed = await alice.wallet.signRecipe(recipe, alice.unshieldedKeystore.signDataAsync);
    const txId = await alice.wallet.submitTransaction(await alice.wallet.finalizeRecipe(signed));
    logger.info(`alice: sent ${NIGHT_PER_WALLET} STAR to ${unfunded.join(', ')} in tx ${txId}`);
    for (const name of unfunded) {
      await waitFor(wallets[name], `${name} NIGHT`, (s) => nightCoins(s).length > 0);
      logger.info(`${name}: NIGHT received`);
    }
  } else {
    logger.info('All wallets have NIGHT already');
  }

  // 2. and 3. Register for DUST, then wait for enough DUST to pay fees.
  for (const name of Object.keys(wallets) as TestWalletName[]) {
    await registerForDust(name, wallets[name]);
  }
  for (const name of Object.keys(wallets) as TestWalletName[]) {
    const s = await waitForDustBalance(name, wallets[name]);
    logger.info(
      `${name}: ${s.unshielded.balances[night] ?? 0n} STAR NIGHT, ` +
        `${s.dust.balance(new Date())} SPECK DUST, address ${wallets[name].unshieldedKeystore.getBech32Address().asString()}`,
    );
  }
  logger.info('All three wallets have NIGHT and DUST');
} catch (err) {
  logger.error(`fund-wallets failed: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`);
  process.exitCode = 1;
} finally {
  for (const w of opened.reverse()) {
    await w.stop().catch((err: unknown) => logger.warn(`stop() failed: ${String(err)}`));
  }
}
