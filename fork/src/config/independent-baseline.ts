import type { AppConfig } from "../types/config";

/**
 * Sheep's market-data lock.
 *
 * Every price, change, headline and basis number has to come from the independent source, so a profile
 * asks one source for market data and news and nothing else, and the cloud's market sources start off.
 * `marketDataSource` is that lock. An empty string is the explicit opt-out: a reader who sets it by hand
 * gets the stock behaviour back and nothing here touches the profile again.
 */

/** The plugin id of this tree's market-data and news source. */
export const INDEPENDENT_SOURCE = "gloom-independent";

/** Gloom Cloud's source id, off in every profile that keeps the lock. */
export const CLOUD_SOURCE = "gloomberb-cloud";

/** Kinds the lock governs: everything that answers with a price or a headline. */
export const LOCKED_CAPABILITY_KINDS: readonly string[] = ["asset-data", "news"];

export interface BaselineResult {
  config: AppConfig;
  changed: boolean;
}

/**
 * Applies the lock to a loaded or saved config. Idempotent: a profile already on the baseline comes back
 * unchanged with `changed: false`, so callers can decide whether a write is needed.
 */
export function applyIndependentBaseline(config: AppConfig): BaselineResult {
  if (config.marketDataSource === "") return { config, changed: false };
  const disabledSources = config.disabledSources ?? [];
  const lockMissing = config.marketDataSource !== INDEPENDENT_SOURCE;
  const cloudOn = !disabledSources.includes(CLOUD_SOURCE);
  if (!lockMissing && !cloudOn) return { config, changed: false };
  return {
    config: {
      ...config,
      marketDataSource: INDEPENDENT_SOURCE,
      disabledSources: cloudOn ? [...disabledSources, CLOUD_SOURCE] : disabledSources,
    },
    changed: true,
  };
}

/**
 * Whether a capability of `kind` from `sourceId` may answer while the lock is on. The router's own
 * aggregate facade (`internalIds`) is always allowed: it is the reader, not a source.
 */
export function marketSourceAllowed(
  sourceId: string | undefined,
  kind: string,
  config: Pick<AppConfig, "marketDataSource">,
  internalIds: ReadonlySet<string> = new Set(),
): boolean {
  const lock = config.marketDataSource;
  if (!lock) return true;
  if (!LOCKED_CAPABILITY_KINDS.includes(kind)) return true;
  if (!sourceId) return true;
  if (sourceId === lock) return true;
  return internalIds.has(sourceId);
}
