import { describe, expect, test } from "bun:test";
import { expandPerpAlias } from "./perp-aliases";

describe("PERP and HL aliases", () => {
  test("PERP:ETH is the Binance USD-M contract", () => {
    expect(expandPerpAlias("PERP:ETH")).toBe("ETHUSDT:BINANCE");
  });

  test("PERP:BTC is the Binance USD-M contract", () => {
    expect(expandPerpAlias("PERP:BTC")).toBe("BTCUSDT:BINANCE");
  });

  test("a coin already spelled as a contract is not suffixed twice", () => {
    expect(expandPerpAlias("PERP:ETHUSDT")).toBe("ETHUSDT:BINANCE");
    expect(expandPerpAlias("PERP:BTCUSDC")).toBe("BTCUSDC:BINANCE");
  });

  test("the alias is case-insensitive", () => {
    expect(expandPerpAlias("perp:eth")).toBe("ETHUSDT:BINANCE");
    expect(expandPerpAlias("Perp:Sol")).toBe("SOLUSDT:BINANCE");
  });

  test("a leading dollar sign is ignored, as every other symbol argument does", () => {
    expect(expandPerpAlias("$PERP:ETH")).toBe("ETHUSDT:BINANCE");
  });

  test("HL:ETH is the Hyperliquid listing", () => {
    expect(expandPerpAlias("HL:ETH")).toBe("ETH:HYPERLIQUID");
  });

  test("HYPERLIQUID:ETH is spelled out too", () => {
    expect(expandPerpAlias("HYPERLIQUID:ETH")).toBe("ETH:HYPERLIQUID");
  });

  test("a Hyperliquid builder dex market keeps its dex", () => {
    expect(expandPerpAlias("HL:xyz:BRENTOIL")).toBe("xyz-BRENTOIL:HYPERLIQUID");
  });

  test("a spot pair named as a perpetual is left to the normal parser", () => {
    expect(expandPerpAlias("PERP:BTC-USD")).toBeNull();
  });

  test("an ordinary symbol is not touched", () => {
    expect(expandPerpAlias("AAPL")).toBeNull();
    expect(expandPerpAlias("ETHUSDT:BINANCE")).toBeNull();
    expect(expandPerpAlias("^TNX")).toBeNull();
  });

  test("an empty alias is refused", () => {
    expect(expandPerpAlias("PERP:")).toBeNull();
    expect(expandPerpAlias("HL:")).toBeNull();
  });
});
