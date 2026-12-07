import { describe, expect, test } from "bun:test";
import { brailleChart, brailleSparkline, formatSigned } from "../braille.ts";
import { buildBasis, contractFor, spotTargetFor } from "../basis.ts";
import { annualizedPercent, dailyPercent } from "../funding.ts";
import { parseFeed } from "../news.ts";
import { daysForRange, resampleDailyBars } from "../provider.ts";
import { targetOf, VENUE_NAMES } from "../symbols.ts";
import { yahooRangeFor } from "../venues/yahoo.ts";
import { pagedKlines } from "../venues/binance-klines.ts";

describe("braille chart", () => {
  test("draws one line per requested row", () => {
    const chart = brailleChart([1, 2, 3, 2, 1], 10, 3);
    expect(chart).toHaveLength(3);
  });

  test("plots braille cells, not block characters", () => {
    const chart = brailleChart([1, 5, 2, 8, 3], 8, 2).join("");
    expect(/[\u2801-\u28ff]/.test(chart)).toBe(true);
  });

  test("an empty series still fills the box with spaces", () => {
    const chart = brailleChart([], 4, 2);
    expect(chart).toHaveLength(2);
    expect(chart.every((line) => line.trim() === "")).toBe(true);
  });

  test("a flat series does not divide by zero", () => {
    const chart = brailleChart([2, 2, 2], 4, 1);
    expect(chart).toHaveLength(1);
    expect(chart[0]).toBeDefined();
  });

  test("sparkline is one row", () => {
    expect(brailleSparkline([1, 4, 2], 6)).toHaveLength(6);
  });

  test("signed formatting keeps the sign", () => {
    expect(formatSigned(1.25, 2, "%")).toBe("+1.25%");
    expect(formatSigned(-1.25, 2, "%")).toBe("-1.25%");
  });
});

describe("funding normalization", () => {
  test("an 8-hour Binance rate annualizes at 3 settlements a day", () => {
    // The figure the old build verified: 0.00001513 x 3 x 365 = 1.6567%.
    expect(annualizedPercent(0.00001513, 3)).toBeCloseTo(1.656735, 5);
  });

  test("the same rate on an hourly venue is eight times the annual figure", () => {
    const binance = annualizedPercent(0.00001513, 3);
    const hyperliquid = annualizedPercent(0.00001513, 24);
    expect(hyperliquid / binance).toBeCloseTo(8, 6);
  });

  test("daily is the annual figure over a year", () => {
    expect(dailyPercent(0.0001, 3)).toBeCloseTo(0.03, 6);
  });
});

describe("basis arithmetic", () => {
  const base = {
    listing: "PERP:ETH",
    coin: "ETH",
    spot: 1500,
    spotVenue: "Binance Spot",
    perp: 1503,
    perpVenue: "Binance USD-M",
    changePercent: 4.65,
    fundingRate: 0.00001513,
    intervalHours: 8,
    settlementsPerDay: 3,
    nextFundingTime: null,
    at: 1_700_000_000_000,
  };

  test("basis is perp minus spot, in bps", () => {
    const reading = buildBasis(base);
    expect(reading.basis).toBeCloseTo(3, 6);
    expect(reading.basisBps).toBeCloseTo(20, 6);
    expect(reading.basisPercent).toBeCloseTo(0.2, 6);
  });

  test("funding keeps the venue interval and the annualized figure", () => {
    const reading = buildBasis(base);
    expect(reading.intervalHours).toBe(8);
    expect(reading.fundingApr).toBeCloseTo(1.656735, 5);
    expect(reading.fundingDailyPercent).toBeCloseTo(0.004539, 6);
  });

  test("a negative basis reads negative", () => {
    const reading = buildBasis({ ...base, spot: 1500, perp: 1497 });
    expect(reading.basisBps).toBeCloseTo(-20, 6);
  });

  test("a contract symbol is not double-suffixed", () => {
    expect(contractFor("ETH", "binance")).toBe("ETHUSDT");
    expect(contractFor("ETHUSDT", "binance")).toBe("ETHUSDT");
    expect(contractFor("ETH", "hyperliquid")).toBe("ETH");
  });
});

describe("range to bars", () => {
  test("one day asks for two bars so a previous close exists", () => {
    expect(daysForRange("1D" as never)).toBe(2);
  });

  test("common ranges map to their day counts", () => {
    expect(daysForRange("1M" as never)).toBe(31);
    expect(daysForRange("3M" as never)).toBe(92);
    expect(daysForRange("1Y" as never)).toBe(365);
  });

  test("max asks for a thousand bars", () => {
    expect(daysForRange("MAX" as never)).toBe(1000);
  });

  test("ALL asks for the whole history, not a month", () => {
    expect(daysForRange("ALL" as never)).toBeGreaterThan(1826);
    expect(yahooRangeFor(daysForRange("ALL" as never))).toBe("max");
  });

  test("an unknown range falls back to a month", () => {
    expect(daysForRange("nonsense" as never)).toBe(31);
  });
});

describe("Yahoo chart range", () => {
  test("a long range asks for the range itself, not one year of bars", () => {
    expect(yahooRangeFor(2)).toBe("5d");
    expect(yahooRangeFor(7)).toBe("5d");
    expect(yahooRangeFor(31)).toBe("1mo");
    expect(yahooRangeFor(92)).toBe("3mo");
    expect(yahooRangeFor(183)).toBe("6mo");
    expect(yahooRangeFor(365)).toBe("1y");
    expect(yahooRangeFor(730)).toBe("2y");
    expect(yahooRangeFor(1826)).toBe("5y");
  });

  test("the 5Y range maps to a range that covers it", () => {
    expect(daysForRange("5Y" as never)).toBe(1826);
    expect(yahooRangeFor(daysForRange("5Y" as never))).toBe("5y");
  });

  test("anything longer asks for the full history", () => {
    expect(yahooRangeFor(3000)).toBe("max");
  });
});

describe("Binance daily bars", () => {
  const DAY = 86_400_000;
  const FIRST = Date.UTC(2020, 0, 1);
  const kline = (openTime: number) => [openTime, "1", "2", "0.5", "1.5", "10", 0, "0", 0, "0", "0", "0"] as const;

  /** A venue holding `count` consecutive days, answering each page the way Binance does. */
  async function readBars(count: number, requested: number, asked: string[] = []) {
    const venue = Array.from({ length: count }, (_, index) => kline(FIRST + index * DAY));
    const original = globalThis.fetch;
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = new URL(String(input));
      asked.push(url.search);
      const limit = Number(url.searchParams.get("limit"));
      const endTime = url.searchParams.get("endTime");
      const upto = endTime === null ? venue : venue.filter((row) => row[0] <= Number(endTime));
      return { ok: true, status: 200, json: async () => upto.slice(-limit) } as unknown as Response;
    }) as typeof fetch;
    try {
      return await pagedKlines("https://venue.test/klines", "BTCUSDT", requested, 1000);
    } finally {
      globalThis.fetch = original;
    }
  }

  test("a range longer than one page walks backwards to complete it", async () => {
    const asked: string[] = [];
    const bars = await readBars(5000, 3000, asked);
    expect(bars.length).toBe(3000);
    expect(bars[0]!.start).toBe(FIRST + 2000 * DAY);
    expect(bars.at(-1)!.start).toBe(FIRST + 4999 * DAY);
    expect(asked.length).toBe(3);
    expect(asked[0]).not.toContain("endTime");
    expect(asked[1]).toContain("endTime");
  });

  test("a short page ends the walk instead of asking again", async () => {
    const asked: string[] = [];
    const bars = await readBars(700, 3000, asked);
    expect(bars.length).toBe(700);
    expect(asked.length).toBe(1);
  });
});

describe("window bars", () => {
  const point = (date: string, close: number) => ({ date: new Date(date), close, priceVenue: "Test" });

  test("daily bars come back as they were", () => {
    const bars = [point("2026-11-02T00:00:00Z", 1), point("2026-11-03T00:00:00Z", 2)];
    expect(resampleDailyBars(bars, "1d")).toEqual(bars);
  });

  test("a week is dated by its Monday and closes on its last session", () => {
    const bars = [
      point("2026-11-02T00:00:00Z", 10), // Mon
      point("2026-11-04T00:00:00Z", 12), // Wed
      point("2026-11-06T00:00:00Z", 15), // Fri
      point("2026-11-09T00:00:00Z", 20), // next Mon
    ];
    const weekly = resampleDailyBars(bars, "1wk");
    expect(weekly).toHaveLength(2);
    expect(weekly[0]!.date.toISOString()).toBe("2026-11-02T00:00:00.000Z");
    expect(weekly[0]!.close).toBe(15);
    expect(weekly[1]!.close).toBe(20);
  });

  test("a month is dated by its first and closes on its last session", () => {
    const bars = [point("2026-10-29T00:00:00Z", 1), point("2026-10-31T00:00:00Z", 2), point("2026-11-02T00:00:00Z", 3)];
    const monthly = resampleDailyBars(bars, "1mo");
    expect(monthly).toHaveLength(2);
    expect(monthly[0]!.date.toISOString()).toBe("2026-10-01T00:00:00.000Z");
    expect(monthly[0]!.close).toBe(2);
  });
});

describe("ticker to venue", () => {
  test("a Binance contract is futures, never spot", () => {
    const target = targetOf("ETHUSDT", "BINANCE");
    expect(target?.venue).toBe("binance-futures");
    expect(target?.symbol).toBe("ETHUSDT");
  });

  test("a bare coin on the Binance venue becomes its contract", () => {
    expect(targetOf("SOL", "BINANCE")?.symbol).toBe("SOLUSDT");
  });

  test("a dash pair on Binance is the spot market", () => {
    const target = targetOf("BTC-USD", "BINANCE");
    expect(target?.venue).toBe("binance-spot");
    expect(target?.symbol).toBe("BTCUSD");
  });

  test("Hyperliquid keeps its own coin names and builder dexs", () => {
    expect(targetOf("ETH", "HYPERLIQUID")?.venue).toBe("hyperliquid");
    expect(targetOf("ETH", "HYPERLIQUID")?.symbol).toBe("ETH");
    expect(targetOf("XYZ-BRENTOIL", "HYPERLIQUID")?.symbol).toBe("xyz:BRENTOIL");
    expect(targetOf("KPEPE", "HYPERLIQUID")?.symbol).toBe("kPEPE");
  });

  test("a US listing goes to Yahoo", () => {
    expect(targetOf("AAPL", "NASDAQ")?.venue).toBe("yahoo");
    expect(targetOf("SPY", "")?.venue).toBe("yahoo");
  });

  test("a share class is spelled Yahoo's way", () => {
    expect(targetOf("BRK.B", "NYSE")?.symbol).toBe("BRK-B");
    expect(targetOf("BRK-B", "")?.symbol).toBe("BRK-B");
  });

  test("a listing Yahoo suffixes is asked for with its venue, which a share-class dash would break", () => {
    expect(targetOf("0700", "HKEX")?.symbol).toBe("0700.HK");
    expect(targetOf("VOD", "LSE")?.symbol).toBe("VOD.L");
    expect(targetOf("7203", "JPX")?.symbol).toBe("7203.T");
    expect(targetOf("SAP", "XETRA")?.symbol).toBe("SAP.DE");
    expect(targetOf("MC", "EPA")?.symbol).toBe("MC.PA");
    expect(targetOf("ASML", "AMS")?.symbol).toBe("ASML.AS");
    expect(targetOf("SHOP", "TSX")?.symbol).toBe("SHOP.TO");
    // The ticker already names its venue, so the single letter after the dot is not a share class.
    expect(targetOf("7203.T", "")?.symbol).toBe("7203.T");
    expect(targetOf("7203:JPX", "")?.symbol).toBe("7203.T");
    expect(targetOf("0700.HK", "")?.symbol).toBe("0700.HK");
  });

  test("an index and a currency pair keep their symbols", () => {
    expect(targetOf("^TNX", "")?.symbol).toBe("^TNX");
    expect(targetOf("EURUSD=X", "")?.symbol).toBe("EURUSD=X");
  });

  test("a bare coin with no exchange is Binance spot", () => {
    const target = targetOf("ETH", "");
    expect(target?.venue).toBe("binance-spot");
    expect(target?.symbol).toBe("ETHUSDT");
  });

  test("a contract symbol with no exchange is spot", () => {
    expect(targetOf("DOGEUSDT", "")?.venue).toBe("binance-spot");
  });

  test("the listing keeps its own exchange beside the venue", () => {
    const target = targetOf("ETH", "HYPERLIQUID");
    expect(target?.exchange).toBe("HYPERLIQUID");
    expect(target?.requested).toBe("ETH");
  });

  test("a venue this plugin does not price is refused, not guessed", () => {
    expect(targetOf("BTC", "BYBIT")).toBeNull();
  });

  test("an empty ticker is refused", () => {
    expect(targetOf("", "")).toBeNull();
  });

  test("venue display names are the quote's priceVenue", () => {
    expect(VENUE_NAMES["binance-futures"]).toBe("Binance USD-M");
    expect(VENUE_NAMES.hyperliquid).toBe("Hyperliquid");
    expect(VENUE_NAMES.yahoo).toBe("Yahoo Finance");
  });
});

describe("news feed parsing", () => {
  const rss = `<?xml version="1.0"?><rss version="2.0"><channel><title>t</title>
    <item><title>Nvidia beats estimates</title><link>https://example.com/a</link>
      <pubDate>Mon, 07 Dec 2026 04:30:00 GMT</pubDate>
      <description><![CDATA[<p>Shares rose &amp; kept going</p>]]></description></item>
    <item><title>Second story</title><link>https://example.com/b</link>
      <pubDate>Mon, 07 Dec 2026 03:00:00 GMT</pubDate></item>
    </channel></rss>`;

  test("reads every item", () => {
    expect(parseFeed(rss, "Test Wire")).toHaveLength(2);
  });

  test("keeps the publication time", () => {
    const first = parseFeed(rss, "Test Wire")[0]!;
    expect(first.publishedAt.getUTCHours()).toBe(4);
    expect(first.publishedAt.getUTCMinutes()).toBe(30);
  });

  test("strips markup and decodes entities from the description", () => {
    const first = parseFeed(rss, "Test Wire")[0]!;
    expect(first.summary).toBe("Shares rose & kept going");
  });

  test("decodes the numeric entities publishers put in titles", () => {
    const wire = `<rss><channel><item><title>Micron&#x2019;s stock &amp; more &#8212; today</title>` +
      `<link>https://example.com/c</link><pubDate>Mon, 07 Dec 2026 04:00:00 GMT</pubDate></item></channel></rss>`;
    expect(parseFeed(wire, "Test Wire")[0]!.title).toBe("Micron\u2019s stock & more \u2014 today");
  });
});

describe("basis spot leg", () => {
  test("a contract that already names its quote asset keeps exactly one", () => {
    expect(spotTargetFor("BTCUSDT")?.symbol).toBe("BTCUSDT");
    expect(spotTargetFor("PERP:BTCUSDT")?.symbol).toBe("BTCUSDT");
    expect(spotTargetFor("HL:BTC")?.symbol).toBe("BTCUSDT");
    expect(spotTargetFor("ETH")?.symbol).toBe("ETHUSDT");
  });
});
