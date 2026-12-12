import type { WalletFacade, FacadeState } from '@midnightntwrk/wallet-sdk-facade';
import {
  type DustWalletOptions,
  type EnvironmentConfiguration,
  FluentWalletBuilder,
  MidnightWalletProvider,
  WalletFactory,
  WalletSeeds,
} from '@midnight-ntwrk/testkit-js';
import { LedgerParameters } from '@midnight-ntwrk/midnight-js-protocol/v9';
import {
  createKeystore,
  DustWallet,
  InMemoryTransactionHistoryStorage,
  mergeWalletEntries,
  ShieldedWallet,
  UnshieldedWallet,
  WalletEntrySchema,
  type UnshieldedKeystore,
} from '@midnightntwrk/wallet-sdk';
import * as Rx from 'rxjs';
import type { Logger } from 'pino';

export { MidnightWalletProvider };

export type WalletSecret =
  | { kind: 'seed'; value: string }
  | { kind: 'mnemonic'; value: string };

/**
 * The serialized state of the three wallet parts. It contains the secret keys
 * of the wallet: keep it encrypted (see src/wallet-cache.ts).
 */
export interface WalletSnapshot {
  version: 1;
  shielded: string;
  unshielded: string;
  dust: string;
}

const DUST_OPTIONS = (): DustWalletOptions => ({
  ledgerParams: LedgerParameters.initialParameters(),
  additionalFeeOverhead: 1_000n,
  feeBlocksMargin: 5,
});

/**
 * Builds testkit's era-aware wallet provider (it declares `supportedEras` and
 * balances/submits for ledger 9) from a seed or mnemonic, without starting it.
 *
 * With a snapshot, the wallet parts start from the saved state, and the sync
 * reads only the blocks after it. If the snapshot cannot be restored, the
 * wallet starts empty and syncs from the start of the chain.
 */
export async function buildWallet(
  logger: Logger,
  env: EnvironmentConfiguration,
  secret: WalletSecret,
  snapshot?: WalletSnapshot,
): Promise<MidnightWalletProvider> {
  const dustOptions = DUST_OPTIONS();
  const fluent = FluentWalletBuilder.forEnvironment(env);
  const config = (fluent as unknown as { config: Record<string, unknown> }).config;
  // Fresh starts on a chain past the v9 fork skip the ledger-8 dust history (the chain re-emitted its dust as v9
  // events when it crossed), so DUST syncs from the boundary instead of replaying every older event. Dust only; the
  // wallet's ledger-8 dust transaction history is not recorded. testkit does not expose the option, so set it on the
  // config it spreads into the dust wallet. Disable with MIDNIGHT_FULL_DUST_HISTORY=1.
  if (process.env['MIDNIGHT_FULL_DUST_HISTORY'] !== '1') {
    config['skipLedgerV8DustHistory'] = true;
  }

  if (snapshot !== undefined) {
    try {
      const restored = await restoreWallet(env, config, secret, snapshot, dustOptions);
      logger.info(`Wallet restored from the saved state (${secret.kind})`);
      return MidnightWalletProvider.withWallet(logger, env, restored.wallet, restored.seeds, restored.keystore);
    } catch (err) {
      logger.warn(`Cannot restore the saved wallet state, so the wallet syncs from the start: ${errorText(err)}`);
    }
  }

  const base = fluent.withDustOptions(dustOptions);
  const builder =
    secret.kind === 'mnemonic' ? base.withMnemonic(secret.value) : base.withSeed(secret.value);
  const { wallet, seeds, keystore } = (await builder.buildWithoutStarting()) as {
    wallet: WalletFacade;
    seeds: WalletSeeds;
    keystore: UnshieldedKeystore;
  };
  logger.info(`Wallet built from ${secret.kind}`);
  return MidnightWalletProvider.withWallet(logger, env, wallet, seeds, keystore);
}

/** The same wallet parts as testkit's WalletFactory makes, but from a snapshot. */
async function restoreWallet(
  env: EnvironmentConfiguration,
  config: Record<string, unknown>,
  secret: WalletSecret,
  snapshot: WalletSnapshot,
  dustOptions: DustWalletOptions,
): Promise<{ wallet: WalletFacade; seeds: WalletSeeds; keystore: UnshieldedKeystore }> {
  if (snapshot.version !== 1) throw new Error(`unknown snapshot version ${String(snapshot.version)}`);
  const seeds =
    secret.kind === 'mnemonic' ? WalletSeeds.fromMnemonic(secret.value) : WalletSeeds.fromMasterSeed(secret.value);
  const keystore = createKeystore({ kind: 'schnorr', secret: seeds.unshielded }, env.walletNetworkId);
  // The types of the configuration objects are not exported by testkit: the
  // objects are the ones testkit gives to the same constructors.
  type AnyConfig = Parameters<typeof ShieldedWallet>[0];
  const shielded = ShieldedWallet(config as AnyConfig).restore(snapshot.shielded);
  const unshielded = UnshieldedWallet({
    ...config,
    txHistoryStorage: new InMemoryTransactionHistoryStorage(WalletEntrySchema, mergeWalletEntries),
  } as unknown as Parameters<typeof UnshieldedWallet>[0]).restore(snapshot.unshielded);
  const dust = DustWallet({
    ...config,
    costParameters: {
      ledgerParams: dustOptions.ledgerParams,
      additionalFeeOverhead: dustOptions.additionalFeeOverhead,
      feeBlocksMargin: dustOptions.feeBlocksMargin,
    },
  } as unknown as Parameters<typeof DustWallet>[0]).restore(snapshot.dust);
  type FacadeArgs = Parameters<typeof WalletFactory.createWalletFacade>;
  const wallet = await WalletFactory.createWalletFacade(
    config as unknown as FacadeArgs[0],
    shielded as unknown as FacadeArgs[1],
    unshielded as unknown as FacadeArgs[2],
    dust as unknown as FacadeArgs[3],
  );
  return { wallet, seeds, keystore };
}

/** Serializes the three wallet parts. Call it when the wallet is synced. */
export async function snapshotWallet(wallet: WalletFacade): Promise<WalletSnapshot> {
  const [shielded, unshielded, dust] = await Promise.all([
    wallet.shielded.serializeState(),
    wallet.unshielded.serializeState(),
    wallet.dust.serializeState(),
  ]);
  return { version: 1, shielded, unshielded, dust };
}

/** The shielded and dust parts count indexes; the unshielded part counts transaction ids. */
type Progress = { isStrictlyComplete(): boolean } & (
  | { appliedIndex: bigint; highestRelevantWalletIndex: bigint }
  | { appliedId: bigint; highestTransactionId: bigint }
);

function progressText(p: Progress | undefined): string {
  if (p === undefined) return 'waiting';
  if (p.isStrictlyComplete()) return 'done';
  const [applied, target] =
    'appliedIndex' in p ? [p.appliedIndex, p.highestRelevantWalletIndex] : [p.appliedId, p.highestTransactionId];
  if (target <= 0n) return 'waiting';
  const pct = Number((applied * 1000n) / target) / 10;
  return `${pct.toFixed(1)}% (${applied}/${target})`;
}

function isSynced(s: FacadeState): boolean {
  return (
    s.shielded.progress.isStrictlyComplete() &&
    s.dust.progress.isStrictlyComplete() &&
    s.unshielded.progress?.isStrictlyComplete() === true &&
    s.protocol._tag === 'Settled'
  );
}

/**
 * Waits until all three wallet parts are synced. It writes the progress one
 * time each `logEveryMs` (testkit's syncWallet writes a line for each state).
 * It fails if the wallet is not synced after `timeout` ms.
 */
export async function syncWallet(
  logger: Logger,
  wallet: WalletFacade,
  timeout = 300_000,
  logEveryMs = 10_000,
): Promise<FacadeState> {
  logger.info('Syncing wallet...');
  const started = Date.now();
  let lastLog = 0;
  const state = await Rx.firstValueFrom(
    wallet.state().pipe(
      Rx.tap((s) => {
        if (Date.now() - lastLog < logEveryMs) return;
        lastLog = Date.now();
        logger.info(
          `Wallet sync: shielded ${progressText(s.shielded.progress)}, ` +
            `unshielded ${progressText(s.unshielded.progress)}, dust ${progressText(s.dust.progress)}`,
        );
      }),
      Rx.filter(isSynced),
      Rx.timeout({
        first: timeout,
        with: () => Rx.throwError(() => new Error(`Wallet sync timeout after ${timeout}ms`)),
      }),
    ),
  );
  logger.info(`Wallet synced in ${Math.round((Date.now() - started) / 1000)} s`);
  return state;
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
