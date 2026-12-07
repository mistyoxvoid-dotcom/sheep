import type { AssetDataProvider } from "gloomberb/types/data-provider";
import type { CorporateActionsData, PricePoint, Quote, TickerFinancials } from "gloomberb/types/financials";
import type { InstrumentSearchResult } from "gloomberb/types/instrument";
import type { TimeRange } from "gloomberb/time-series";
import { binanceFuturesBars, binanceFuturesBarsFor, binanceFuturesQuote } from "./venues/binance-futures.ts";
import { binanceSpotBars, binanceSpotBarsFor, binanceSpotQuote, type VenueQuote } from "./venues/binance-spot.ts";
import { hyperliquidCandles, hyperliquidDailyBars, hyperliquidQuote } from "./venues/hyperliquid.ts";
import { yahooBarsFor, yahooCorporateActions, yahooDailyBars, yahooFxRate, yahooQuote, yahooSearch } from "./venues/yahoo.ts";
import { targetOf, VENUE_NAMES, type Target } from "./symbols.ts";

/** The provider id a quote reports, and the source id the router routes on. */
export const PROVIDER_ID = "gloom-independent";

/** The provider's name as a reader sees it. */
export const PROVIDER_NAME = "Gloom Independent";

/** Priority 10: ahead of Gloom Cloud (100) and of any marketplace data plugin (default 1000). */
export const PROVIDER_PRIORITY = 10;

const QUOTE_TTL_MS = 4000;
const HISTORY_TTL_MS = 60_000;

interface Cached<T> {
  at: number;
  value: T;
}

const quoteCache = new Map<string, Cached<VenueQuote>>();
const historyCache = new Map<string, Cached<PricePoint[]>>();

/**
 * Drops every cached read. The CLI never needs this (a 4-second quote cache is the point), but a
 * verification run does: it has to compare a read taken now, not one taken a moment ago.
 */
export function resetCaches(): void {
  quoteCache.clear();
  historyCache.clear();
}

function cacheKey(target: Target): string {
  return `${target.venue}:${target.symbol}`;
}

async function cachedQuote(target: Target): Promise<VenueQuote> {
  const key = cacheKey(target);
  const hit = quoteCache.get(key);
  if (hit && Date.now() - hit.at < QUOTE_TTL_MS) return hit.value;
  const value = await readVenue(target);
  quoteCache.set(key, { at: Date.now(), value });
  return value;
}

async function readVenue(target: Target): Promise<VenueQuote> {
  switch (target.venue) {
    case "binance-spot": return await binanceSpotQuote(target);
    case "binance-futures": return await binanceFuturesQuote(target);
    case "hyperliquid": return await hyperliquidQuote(target);
    case "yahoo": return await yahooQuote(target);
  }
}

/** Bars for a listing, oldest first, from whichever venue prices it. */
async function readBars(target: Target, days: number): Promise<Array<{ start: number; close: number }>> {
  switch (target.venue) {
    case "binance-spot": return await binanceSpotBars(target.symbol, days);
    case "binance-futures": return await binanceFuturesBars(target.symbol, days);
    case "hyperliquid": return await hyperliquidDailyBars(target.symbol, days);
    case "yahoo": {
      const bars = await yahooDailyBars(target.symbol, days);
      return bars.map((bar) => ({ start: bar.start, close: bar.close }));
    }
  }
}

/**
 * Intraday bars of one size covering `days` back from now, oldest first, from whichever venue prices it.
 *
 * A 45-minute bar exists on no venue, so it is three 15-minute bars folded together; every other size is
 * asked for as it is. The venues cap how deep one answer goes, so a long range at a fine size comes back
 * shorter rather than empty.
 */
async function readIntradayBars(target: Target, resolution: string, days: number): Promise<Array<{ start: number; close: number }>> {
  const step = INTRADAY_MS[resolution];
  if (step === undefined) throw new Error(`No ${resolution} bars for ${target.symbol}: this source serves 1m to 1h, and daily`);
  const fused = resolution === "45m";
  const size = fused ? "15m" : resolution;
  const wanted = Math.min(Math.max(Math.ceil((days * DAY_MS) / step) * (fused ? 3 : 1), 2), 5000);
  switch (target.venue) {
    case "binance-spot": return await binanceSpotBarsFor(target.symbol, size, wanted);
    case "binance-futures": return await binanceFuturesBarsFor(target.symbol, size, wanted);
    case "hyperliquid": {
      const bars = await hyperliquidCandles(target.symbol, size, days * DAY_MS);
      return fused ? fuseBars(bars, step) : bars;
    }
    case "yahoo": {
      const bars = await yahooBarsFor(target.symbol, size as "1m" | "5m" | "15m" | "30m" | "1h", days);
      const rows = bars.map((bar) => ({ start: bar.start, close: bar.close }));
      return fused ? fuseBars(rows, step) : rows;
    }
  }
}

/** One venue bar as the host's price point. */
function pointOf(bar: { start: number; close: number }, target: Target): PricePoint {
  return { date: new Date(bar.start), close: bar.close, priceVenue: VENUE_NAMES[target.venue] };
}

/**
 * A range with no end: every bar the source keeps. Venues clamp it to the history they have, so this only
 * has to be longer than any of them (Yahoo's SPY history starts in 1993).
 */
export const ALL_HISTORY_DAYS = 20_000;

const DAY_MS = 86_400_000;

/** The bar sizes a chart can draw: intraday from the venues' candles, longer from the daily series. */
type ChartSize = "1m" | "5m" | "15m" | "30m" | "45m" | "1h" | "1d" | "1wk" | "1mo";

/** The ranges a chart of the session's own hours, in the bar size that shows them. */
const INTRADAY_RANGE: Readonly<Record<string, ChartSize>> = { "1D": "5m", "5D": "5m", "1W": "1h" };

/** The bar sizes a dated window (`--from`, `--to`, `--interval`) is read in. */
const WINDOW_BAR_SIZES: Readonly<Record<string, "1d" | "1wk" | "1mo">> = {
  "1d": "1d", daily: "1d",
  "1wk": "1wk", weekly: "1wk",
  "1mo": "1mo", monthly: "1mo",
};

/** The day a week or month bar is dated by: its Monday, or the first of its month. */
function periodStart(time: number, size: "1wk" | "1mo"): number {
  const day = new Date(time);
  if (size === "1mo") return Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), 1);
  const sinceMonday = (day.getUTCDay() + 6) % 7;
  return Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate() - sinceMonday);
}

/** How long one bar of each intraday size lasts, in milliseconds. */
const INTRADAY_MS: Readonly<Record<string, number>> = {
  "1m": 60_000, "5m": 300_000, "15m": 900_000, "30m": 1_800_000, "45m": 2_700_000, "1h": 3_600_000,
};

/** The intraday bar sizes a chart can ask for, with the longest range each one reaches on these venues. */
const CHART_SUPPORT = [
  { resolution: "1m", maxRange: "1W" },
  { resolution: "5m", maxRange: "1M" },
  { resolution: "15m", maxRange: "1M" },
  { resolution: "30m", maxRange: "1M" },
  { resolution: "45m", maxRange: "1M" },
  { resolution: "1h", maxRange: "1Y" },
  { resolution: "1d", maxRange: "ALL" },
  { resolution: "1wk", maxRange: "ALL" },
  { resolution: "1mo", maxRange: "ALL" },
] as const;

/** Bars folded from three of their own into one: 45 minutes is three 15-minute bars. */
function fuseBars(bars: ReadonlyArray<{ start: number; close: number }>, step: number): Array<{ start: number; close: number }> {
  const byStart = new Map<number, number>();
  for (const bar of bars) byStart.set(Math.floor(bar.start / step) * step, bar.close);
  return [...byStart.entries()].sort(([left], [right]) => left - right).map(([start, close]) => ({ start, close }));
}

/**
 * Daily bars folded into the bar size asked for: a week's or month's bar is dated by its first day and
 * closes on its last session's close.
 */
export function resampleDailyBars(points: readonly PricePoint[], size: "1d" | "1wk" | "1mo"): PricePoint[] {
  if (size === "1d") return [...points];
  // Oldest first, so each later bar of a period replaces the close of the one before it.
  const byPeriod = new Map<number, PricePoint>();
  for (const point of points) {
    const start = periodStart(new Date(point.date).getTime(), size);
    byPeriod.set(start, { ...point, date: new Date(start) });
  }
  return [...byPeriod.entries()].sort(([left], [right]) => left - right).map(([, point]) => point);
}

/** How many daily bars a chart range asks for. */
export function daysForRange(range: TimeRange): number {
  const text = String(range).toLowerCase();
  // ALL is the whole history, not a window: read as an unknown range it fell back to a month.
  if (text === "all") return ALL_HISTORY_DAYS;
  if (text.startsWith("1d") || text === "d" || text === "day") return 2;
  if (text.startsWith("5d") || text.startsWith("1w")) return 7;
  if (text.startsWith("1m") || text.startsWith("mo")) return 31;
  if (text.startsWith("3m")) return 92;
  if (text.startsWith("6m")) return 183;
  if (text.startsWith("1y") || text === "y" || text === "year") return 365;
  if (text.startsWith("2y")) return 730;
  if (text.startsWith("5y")) return 1826;
  if (text.startsWith("max")) return 1000;
  const digits = Number(text.replace(/[^0-9]/g, ""));
  return Number.isFinite(digits) && digits > 0 ? Math.min(digits, 1000) : 31;
}

/**
 * Turns one venue reading into a host quote.
 *
 * `symbol` echoes the listing exactly as the host asked for it (`PERP:ETH` stays `PERP:ETH` through the
 * parser's expansion only if the host passed that; otherwise it is the contract). `exchangeName` keeps the
 * listing's own exchange and `priceVenue` names the venue that actually priced it: the two are never
 * collapsed, because "ETH" and "Hyperliquid" answer different questions.
 */
export function toQuote(venueQuote: VenueQuote, target: Target): Quote {
  const now = Date.now();
  const quote: Quote = {
    symbol: target.requested,
    providerId: PROVIDER_ID,
    // Every number came from the venue's own API on this read. `delayed` in this app means the free
    // cloud feed, which holds prints back fifteen minutes; this source never reads it, so a quote
    // that left it unset would be marked late on every pane.
    dataSource: "live",
    price: venueQuote.price,
    currency: venueQuote.currency,
    change: venueQuote.change,
    changePercent: venueQuote.changePercent,
    lastUpdated: venueQuote.lastUpdated,
    receivedAt: now,
    retrievedAt: now,
    priceVenue: venueQuote.venue,
    name: venueQuote.name,
    ...(venueQuote.previousClose !== null ? { previousClose: venueQuote.previousClose } : {}),
    ...(target.exchange ? { exchangeName: target.exchange, listingExchangeName: target.exchange } : {}),
    ...(venueQuote.high !== undefined ? { high: venueQuote.high } : {}),
    ...(venueQuote.low !== undefined ? { low: venueQuote.low } : {}),
    ...(venueQuote.volume !== undefined ? { volume: venueQuote.volume } : {}),
    ...(venueQuote.mark !== undefined ? { mark: venueQuote.mark } : {}),
    ...(venueQuote.indexPrice !== undefined ? { indexPrice: venueQuote.indexPrice } : {}),
    ...(venueQuote.marketState ? { marketState: venueQuote.marketState as Quote["marketState"] } : {}),
  };
  if (venueQuote.extended) {
    const { price, change, changePercent, session } = venueQuote.extended;
    if (session === "pre") {
      quote.preMarketPrice = price;
      quote.preMarketChange = change;
      quote.preMarketChangePercent = changePercent;
    } else {
      quote.postMarketPrice = price;
      quote.postMarketChange = change;
      quote.postMarketChangePercent = changePercent;
    }
    quote.extendedSessionPrint = true;
  }
  return quote;
}

/**
 * The independent market-data provider: no Gloom Cloud, no fallback. Every read is answered from the
 * venue's own API or it fails loudly, because a silent fallback is how a "live" price ends up delayed.
 */
export function createIndependentProvider(): AssetDataProvider {
  return {
    id: PROVIDER_ID,
    name: PROVIDER_NAME,
    priority: PROVIDER_PRIORITY,

    canProvide(ticker: string, exchange?: string): boolean {
      return targetOf(ticker, exchange) !== null;
    },

    primaryMarketSourceName(): string {
      return PROVIDER_NAME;
    },

    async getQuote(ticker: string, exchange?: string): Promise<Quote> {
      if (process.env.SHEEP_DEBUG) {
        console.error(`[sheep] getQuote(${JSON.stringify(ticker)}, ${JSON.stringify(exchange)})`);
      }
      const target = targetOf(ticker, exchange);
      if (!target) {
        throw new Error(`No quote provider available for ${ticker}${exchange ? `:${exchange}` : ""} (asked as ${JSON.stringify({ ticker, exchange })})`);
      }
      const quote = toQuote(await cachedQuote(target), target);
      if (process.env.SHEEP_DEBUG) console.error(`[sheep] quote ${JSON.stringify(quote)}`);
      return quote;
    },

    async getTickerFinancials(ticker: string, exchange?: string): Promise<TickerFinancials> {
      const quote = await this.getQuote(ticker, exchange);
      return {
        quote,
        annualStatements: [],
        quarterlyStatements: [],
        priceHistory: [],
      };
    },

    async getPriceHistory(ticker: string, exchange: string, range: TimeRange): Promise<PricePoint[]> {
      const target = targetOf(ticker, exchange);
      if (process.env.SHEEP_DEBUG) {
        console.error(`[sheep] getPriceHistory(${JSON.stringify(ticker)}, ${JSON.stringify(exchange)}, ${JSON.stringify(range)})`);
      }
      if (!target) return [];
      const days = daysForRange(range);
      // A day or a week is a chart of that day's or week's hours, not of its closes.
      const intraday = INTRADAY_RANGE[String(range).toUpperCase()];
      const key = `${cacheKey(target)}:${intraday ?? days}`;
      const hit = historyCache.get(key);
      if (hit && Date.now() - hit.at < HISTORY_TTL_MS) return hit.value;
      const bars = intraday ? await readIntradayBars(target, intraday, days) : await readBars(target, days);
      const points: PricePoint[] = bars.map((bar) => ({
        date: new Date(bar.start),
        close: bar.close,
        priceVenue: VENUE_NAMES[target.venue],
      }));
      // An empty read is cached only as long as the next one: a venue's blip is not "this symbol has no bars".
      if (points.length > 0) historyCache.set(key, { at: Date.now(), value: points });
      return points;
    },

    /**
     * The bars a chart asks for at the size it is drawn in: daily, weekly and monthly from the daily series, and
     * 1m to 1h from the venue's own intraday candles.
     */
    async getPriceHistoryForResolutionWithMetadata(
      ticker: string, exchange: string, range: TimeRange, resolution: ChartSize,
    ): Promise<{ points: PricePoint[]; resolution: ChartSize; sourceName: string }> {
      const target = targetOf(ticker, exchange);
      if (!target) return { points: [], resolution, sourceName: PROVIDER_NAME };
      const days = daysForRange(range);
      if (resolution === "1d" || resolution === "1wk" || resolution === "1mo") {
        const bars = await readBars(target, days);
        return { points: resampleDailyBars(bars.map((bar) => pointOf(bar, target)), resolution), resolution, sourceName: PROVIDER_NAME };
      }
      const bars = await readIntradayBars(target, resolution, days);
      return { points: bars.map((bar) => pointOf(bar, target)), resolution, sourceName: PROVIDER_NAME };
    },

    /** The bar sizes this source charts, and how far back each one reaches. */
    getChartResolutionSupport(): ReadonlyArray<{ resolution: ChartSize; maxRange: TimeRange }> {
      return CHART_SUPPORT;
    },

    /**
     * A listing's splits and dividends, which Yahoo publishes beside its bars. Contracts and pairs have no
     * shares to split: their answer is empty and says so.
     */
    async getCorporateActions(ticker: string, exchange?: string): Promise<CorporateActionsData> {
      const target = targetOf(ticker, exchange);
      const none: CorporateActionsData = {
        providerId: PROVIDER_ID,
        symbol: ticker,
        dividends: [],
        splits: [],
        earnings: [],
        coverage: { dividends: "unavailable", splits: "unavailable", earnings: "unavailable" },
      };
      if (!target || target.venue !== "yahoo") return none;
      const actions = await yahooCorporateActions(target.symbol);
      return {
        providerId: PROVIDER_ID,
        fetchedAt: new Date().toISOString(),
        symbol: ticker,
        ...(target.exchange ? { exchange: target.exchange } : {}),
        dividends: actions.dividends,
        splits: actions.splits.map((row) => ({
          date: row.date,
          ratio: row.ratio,
          fromFactor: row.denominator,
          toFactor: row.numerator,
          description: `${row.numerator}-for-${row.denominator}`,
        })),
        earnings: [],
        coverage: { dividends: "available", splits: "available", earnings: "unavailable" },
      };
    },

    /**
     * The bars a dated window holds, which a chart and `history --from` ask for: the ranges above are spans
     * back from now, so this reads back as far as the window's start and keeps only the bars inside it.
     */
    async getDetailedPriceHistoryWithMetadata(
      ticker: string, exchange: string, startDate: Date, endDate: Date, barSize: string,
    ): Promise<{ points: PricePoint[]; resolution: "1d" | "1wk" | "1mo"; sourceName: string }> {
      const target = targetOf(ticker, exchange);
      const size = WINDOW_BAR_SIZES[barSize];
      if (!size) {
        throw new Error(`No ${barSize} bars for ${ticker}: this source serves daily, weekly and monthly bars`);
      }
      if (!target) return { points: [], resolution: size, sourceName: PROVIDER_NAME };
      // Nightly bars reach back from now, so a window that opened years ago asks for all the years since.
      const days = Math.max(2, Math.ceil((Date.now() - startDate.getTime()) / DAY_MS) + 7);
      const from = startDate.getTime();
      const to = endDate.getTime();
      const points: PricePoint[] = (await readBars(target, days))
        .filter((bar) => bar.start >= from && bar.start <= to)
        .map((bar) => ({ date: new Date(bar.start), close: bar.close, priceVenue: VENUE_NAMES[target.venue] }));
      return { points: resampleDailyBars(points, size), resolution: size, sourceName: PROVIDER_NAME };
    },

    async getExchangeRate(fromCurrency: string): Promise<number> {
      return await yahooFxRate(fromCurrency);
    },

    /**
     * The description a story's page carries in its `description` metadata. The panes ask for this lazily
     * when a row is selected; a page without one answers null rather than inventing a summary.
     */
    async getArticleSummary(url: string): Promise<string | null> {
      try {
        const response = await fetch(url, {
          headers: { "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)" },
          signal: AbortSignal.timeout(7000),
        });
        if (!response.ok) return null;
        const html = await response.text();
        const match = /<meta[^>]+(?:name|property)=["'](?:description|og:description)["'][^>]+content=["']([^"']+)["']/i.exec(html)
          ?? /<meta[^>]+content=["']([^"']+)["'][^>]+(?:name|property)=["'](?:description|og:description)["']/i.exec(html);
        const text = match?.[1]?.replace(/\s+/g, " ").trim();
        return text && text.length > 0 ? text : null;
      } catch {
        return null;
      }
    },

    async search(query: string): Promise<InstrumentSearchResult[]> {
      const rows = await yahooSearch(query);
      return rows.map((row) => ({
        providerId: PROVIDER_ID,
        symbol: row.symbol,
        name: row.name,
        exchange: row.exchange,
        type: row.type,
        ...(row.currency ? { currency: row.currency } : {}),
      }));
    },
  };
}
