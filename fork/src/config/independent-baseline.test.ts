import { describe, expect, test } from "bun:test";
import type { AppConfig } from "../types/config";
import { applyIndependentBaseline, CLOUD_SOURCE, marketSourceAllowed } from "./independent-baseline";

function config(overrides: Partial<AppConfig> = {}): AppConfig {
  return {
    dataDir: "/tmp/sheep-test",
    disabledPlugins: [],
    disabledSources: [],
    pluginConfig: {},
    ...overrides,
  } as AppConfig;
}

describe("the independent baseline", () => {
  test("a fresh profile locks the source and turns the cloud off", () => {
    const result = applyIndependentBaseline(config());
    expect(result.changed).toBe(true);
    expect(result.config.marketDataSource).toBe("gloom-independent");
    expect(result.config.disabledSources).toContain(CLOUD_SOURCE);
  });

  test("an existing profile that had the cloud on is migrated by the same call", () => {
    const result = applyIndependentBaseline(config({ disabledSources: [], marketDataSource: undefined }));
    expect(result.config.disabledSources).toEqual([CLOUD_SOURCE]);
  });

  test("a profile already on the baseline is not rewritten", () => {
    const on = config({ marketDataSource: "gloom-independent", disabledSources: [CLOUD_SOURCE] });
    const result = applyIndependentBaseline(on);
    expect(result.changed).toBe(false);
    expect(result.config).toBe(on);
  });

  test("other disabled sources the reader chose are kept", () => {
    const result = applyIndependentBaseline(config({ disabledSources: ["some-broker"] }));
    expect(result.config.disabledSources).toContain("some-broker");
    expect(result.config.disabledSources).toContain(CLOUD_SOURCE);
  });

  test("the cloud is not listed twice", () => {
    const result = applyIndependentBaseline(config({ disabledSources: [CLOUD_SOURCE] }));
    expect(result.config.disabledSources.filter((id) => id === CLOUD_SOURCE)).toHaveLength(1);
  });

  test("an explicit empty lock is the opt-out and is left alone", () => {
    const optedOut = config({ marketDataSource: "", disabledSources: [] });
    const result = applyIndependentBaseline(optedOut);
    expect(result.changed).toBe(false);
    expect(result.config).toBe(optedOut);
    expect(result.config.disabledSources).toEqual([]);
  });
});

describe("the lock at routing time", () => {
  const locked = { marketDataSource: "gloom-independent" } as Pick<AppConfig, "marketDataSource">;

  test("the locked source answers", () => {
    expect(marketSourceAllowed("gloom-independent", "asset-data", locked)).toBe(true);
    expect(marketSourceAllowed("gloom-independent", "news", locked)).toBe(true);
  });

  test("another market source does not answer, whatever plugin installed it", () => {
    expect(marketSourceAllowed("gloomberb-cloud", "asset-data", locked)).toBe(false);
    expect(marketSourceAllowed("alpaca-data", "asset-data", locked)).toBe(false);
    expect(marketSourceAllowed("some-marketplace-feed", "news", locked)).toBe(false);
  });

  test("the router's own facade still answers: it is the reader, not a source", () => {
    expect(marketSourceAllowed("router", "asset-data", locked, new Set(["router"]))).toBe(true);
  });

  test("kinds outside market data are untouched by the lock", () => {
    expect(marketSourceAllowed("a-broker", "plugin-service", locked)).toBe(true);
    expect(marketSourceAllowed("a-series", "chart-series", locked)).toBe(true);
  });

  test("without a lock every source answers as before", () => {
    expect(marketSourceAllowed("alpaca-data", "asset-data", {} as Pick<AppConfig, "marketDataSource">)).toBe(true);
  });
});
