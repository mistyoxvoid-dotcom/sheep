import { fetchJson, num, percentOf } from "../http.ts";
import type { Target } from "../symbols.ts";
import type { VenueQuote } from "./binance-spot.ts";

const CHART = "https://query1.finance.yahoo.com/v8/finance/chart";

interface TradingPeriod {
  timezone?: string;
  start?: number;
  end?: number;
  gmtoffset?: number;
}

interface ChartMeta {
  currency?: string;
  symbol?: string;
  exchangeName?: string;
  fullExchangeName?: string;
  instrumentType?: string;
  regularMarketPrice?: number;
  regularMarketTime?: number;
  chartPreviousClose?: number;
  previousClose?: number;
  regularMarketDayHigh?: number;
  regularMarketDayLow?: number;
  regularMarketVolume?: number;
  fiftyTwoWeekHigh?: number;
  fiftyTwoWeekLow?: number;
  longName?: string;
  shortName?: string;
  marketState?: string;
  /** Seconds east of UTC for the exchange's clock. */
  gmtoffset?: number;
  currentTradingPeriod?: { pre?: TradingPeriod; regular?: TradingPeriod; post?: TradingPeriod };
}

interface ChartEvents {
  splits?: Record<string, { date?: number; numerator?: number; denominator?: number; splitRatio?: string }>;
  dividends?: Record<string, { date?: number; amount?: number }>;
}

interface ChartResult {
  meta: ChartMeta;
  timestamp?: number[];
  indicators?: { quote?: Array<{ close?: Array<number | null>; open?: Array<number | null> }> };
  events?: ChartEvents;
}

interface ChartResponse {
  chart: { result?: ChartResult[]; error?: { description?: string } | null };
}

export interface ExtendedSession {
  price: number;
  change: number;
  changePercent: number;
  session: "pre" | "post";
}

/** Reads one chart URL, or throws the venue's own description of what it refused. */
async function readChartUrl(url: string): Promise<ChartResult> {
  const payload = await fetchJson<ChartResponse>(url, { timeoutMs: 9000, retries: 2 });
  const result = payload.chart.result?.[0];
  if (!result || !result.meta) {
    throw new Error(payload.chart.error?.description ?? `Yahoo returned no chart for this symbol`);
  }
  return result;
}

async function readChart(symbol: string, range: string, interval: string, includePrePost: boolean): Promise<ChartResult> {
  return readChartUrl(`${CHART}/${encodeURIComponent(symbol)}?range=${range}&interval=${interval}&includePrePost=${includePrePost}&events=div%2Csplits`);
}

/**
 * Every daily bar the venue keeps, read by dates: `range=max` answers monthly, which is coarser than daily.
 */
async function readDailyFromFirstBar(symbol: string): Promise<ChartResult> {
  const now = Math.floor(Date.now() / 1000);
  return readChartUrl(`${CHART}/${encodeURIComponent(symbol)}?period1=0&period2=${now}&interval=1d&includePrePost=false&events=div%2Csplits`);
}

/**
 * Yahoo Finance.
 *
 * The change baseline is the **one-day** chart's `chartPreviousClose`, which is the previous session's
 * close. A five-day range puts the close from a week ago in that field (AAPL 358.54 instead of 346.85),
 * which turned a −0.28% day into −3.53%; this never reads a 5-day chart for the baseline. When a same-day
 * chart has no usable reference, the last settled daily bar supplies it instead.
 *
 * `includePrePost` is always on, so pre- and post-market prints are read from the same response and the
 * regular close stays the primary price.
 */
export async function yahooQuote(target: Target): Promise<VenueQuote> {
  const day = await readChart(target.symbol, "1d", "1m", true);
  const meta = day.meta;
  const price = num(meta.regularMarketPrice) ?? lastClose(day);
  if (price === null || !(price > 0)) throw new Error(`Yahoo returned no price for ${target.symbol}`);

  // The baseline AND the session date it belongs to: the host hides a move it cannot date, so a price
  // with no dated reference reads as "no change" however right the number is.
  const settled = await settledBaseline(target.symbol, meta);
  const fromChart = num(meta.chartPreviousClose);
  const previousClose = fromChart && fromChart > 0 ? fromChart : settled?.close ?? null;
  const previousCloseDate = settled?.date;

  const change = previousClose === null ? 0 : price - previousClose;
  const extended = extendedSession(day);
  return {
    venue: "Yahoo Finance",
    price,
    previousClose,
    ...(previousCloseDate ? { previousCloseDate } : {}),
    ...(fromChart && fromChart > 0 && settled ? { previousCloseSource: "history" as const } : {}),
    change,
    changePercent: percentOf(change, previousClose),
    changeBasis: null,
    currency: meta.currency ?? "USD",
    lastUpdated: (meta.regularMarketTime ? meta.regularMarketTime * 1000 : Date.now()),
    high: num(meta.regularMarketDayHigh) ?? undefined,
    low: num(meta.regularMarketDayLow) ?? undefined,
    volume: num(meta.regularMarketVolume) ?? undefined,
    name: meta.longName ?? meta.shortName ?? target.symbol,
    marketState: meta.marketState,
    extended: extended ?? undefined,
  };
}

/** Exchange-local calendar date of an instant, from the venue's own offset. */
function localDate(epochSeconds: number, offsetSeconds: number): string {
  return new Date((epochSeconds + offsetSeconds) * 1000).toISOString().slice(0, 10);
}

/**
 * The last settled session close before the session in progress, with the date it belongs to.
 *
 * A five-day daily chart carries the closes and their session dates; the last bar is the session in
 * progress, so the baseline is the last bar dated before today on the exchange's clock. This is the same
 * number a one-day chart calls `chartPreviousClose`, and it is the only source of the session DATE, which
 * is what makes a move show as a move.
 */
async function settledBaseline(
  symbol: string,
  meta: ChartMeta,
): Promise<{ close: number; date: string } | null> {
  try {
    const daily = await readChart(symbol, "5d", "1d", false);
    const stamps = daily.timestamp ?? [];
    const closes = daily.indicators?.quote?.[0]?.close ?? [];
    const offset = num(meta.gmtoffset) ?? 0;
    const today = localDate(num(meta.regularMarketTime) ?? Math.floor(Date.now() / 1000), offset);
    let best: { close: number; date: string } | null = null;
    for (let index = 0; index < stamps.length; index += 1) {
      const stamp = stamps[index];
      const close = num(closes[index]);
      if (stamp === undefined || close === null || close <= 0) continue;
      const date = localDate(stamp, offset);
      if (date >= today) continue;
      best = { close, date };
    }
    return best;
  } catch {
    return null;
  }
}

function lastClose(day: ChartResult): number | null {
  const closes = (day.indicators?.quote?.[0]?.close ?? []);
  for (let index = closes.length - 1; index >= 0; index -= 1) {
    const value = num(closes[index]);
    if (value !== null && value > 0) return value;
  }
  return null;
}

/**
 * The pre- or post-market print from the 1-minute bars Yahoo returned with the chart: the last bar before
 * the regular session opened, or the last one after it closed. Null outside an extended session.
 */
/**
 * The pre- or post-market print, but ONLY while that session is open right now.
 *
 * The one-day chart also carries yesterday-morning's pre-market bars; showing those as "pre-market" hours
 * after the fact would be a stale number wearing a live label, so the venue's own trading windows are
 * compared against the clock and the session is reported only inside them.
 */
export function extendedSession(day: ChartResult, now = Date.now()): ExtendedSession | null {
  const stamps = day.timestamp ?? [];
  const closes = day.indicators?.quote?.[0]?.close ?? [];
  const periods = day.meta.currentTradingPeriod;
  const regular = periods?.regular;
  const start = regular?.start;
  const end = regular?.end;
  if (!stamps.length || !start || !end) return null;
  const nowSeconds = Math.floor(now / 1000);
  const preWindow = periods?.pre;
  const postWindow = periods?.post;
  const inPre = preWindow?.start !== undefined && preWindow.end !== undefined
    ? nowSeconds >= preWindow.start && nowSeconds < preWindow.end : nowSeconds < start;
  const inPost = postWindow?.start !== undefined && postWindow.end !== undefined
    ? nowSeconds >= postWindow.start && nowSeconds <= postWindow.end : false;
  if (!inPre && !inPost) return null;

  const baseline = num(day.meta.regularMarketPrice);
  const values: number[] = [];
  for (let index = 0; index < stamps.length; index += 1) {
    const stamp = stamps[index];
    const close = num(closes[index]);
    if (!stamp || close === null || close <= 0) continue;
    // The extended print is the one outside the regular session, on the session's own day.
    if (inPost ? stamp > end : stamp < start) values.push(close);
  }
  const price = values[values.length - 1];
  if (price === undefined) return null;
  const base = baseline ?? price;
  return {
    price,
    change: price - base,
    changePercent: percentOf(price - base, base),
    session: inPost ? "post" : "pre",
  };
}

export interface YahooBar {
  start: number;
  open: number | null;
  high: number | null;
  low: number | null;
  close: number;
  volume: number | null;
}

/**
 * The chart range that covers `days` of history.
 *
 * A 5Y chart that asks Yahoo for `1y` draws one year of bars under a five-year axis, so every range
 * gets its own request: `2y` and `5y` are real ranges Yahoo serves, and anything longer asks for the
 * venue's full history rather than silently truncating at a year.
 */
const YAHOO_RANGES: ReadonlyArray<readonly [days: number, range: string]> = [
  // A week is the five sessions `5d` holds; `1mo` gave a 1W chart a month of bars.
  [7, "5d"], [31, "1mo"], [92, "3mo"], [183, "6mo"], [365, "1y"], [730, "2y"], [1826, "5y"],
];

export function yahooRangeFor(days: number): string {
  return YAHOO_RANGES.find(([covers]) => days <= covers)?.[1] ?? "max";
}

/** Daily bars for a listing, oldest first. */
export async function yahooDailyBars(symbol: string, days: number): Promise<YahooBar[]> {
  const range = yahooRangeFor(days);
  // `max` is the one named range that comes back coarser than daily, so the full history is read by dates.
  const chart = range === "max" ? await readDailyFromFirstBar(symbol) : await readChart(symbol, range, "1d", false);
  return barsOf(chart);
}

/** Intraday bars with pre- and post-market included. */
export async function yahooIntradayBars(symbol: string, range: "1d" | "5d" = "1d"): Promise<YahooBar[]> {
  const chart = await readChart(symbol, range, range === "1d" ? "5m" : "15m", true);
  return barsOf(chart);
}

/**
 * The range Yahoo serves each intraday interval over: a minute is capped at a week, five to thirty minutes at
 * sixty days, an hour at two years. Asking past the cap comes back empty rather than shorter.
 */
const YAHOO_INTRADAY_RANGES: Readonly<Record<string, { interval: string; ranges: ReadonlyArray<readonly [days: number, range: string]> }>> = {
  "1m": { interval: "1m", ranges: [[7, "5d"]] },
  "5m": { interval: "5m", ranges: [[7, "5d"], [31, "1mo"], [60, "3mo"]] },
  "15m": { interval: "15m", ranges: [[7, "5d"], [31, "1mo"], [60, "3mo"]] },
  "30m": { interval: "30m", ranges: [[7, "5d"], [31, "1mo"], [60, "3mo"]] },
  "1h": { interval: "60m", ranges: [[7, "5d"], [31, "1mo"], [92, "3mo"], [183, "6mo"], [365, "1y"], [730, "2y"]] },
};

/** Intraday bars of one size, oldest first, as deep as the venue will answer that size. */
export async function yahooBarsFor(symbol: string, size: "1m" | "5m" | "15m" | "30m" | "1h", days: number): Promise<YahooBar[]> {
  const spec = YAHOO_INTRADAY_RANGES[size]!;
  const range = spec.ranges.find(([covers]) => days <= covers)?.[1] ?? spec.ranges.at(-1)![1];
  return barsOf(await readChart(symbol, range, spec.interval, true));
}

function barsOf(chart: ChartResult): YahooBar[] {
  const stamps = chart.timestamp ?? [];
  const quote = chart.indicators?.quote?.[0] ?? {};
  const bars: YahooBar[] = [];
  for (let index = 0; index < stamps.length; index += 1) {
    const close = num(quote.close?.[index]);
    const stamp = stamps[index];
    if (stamp === undefined || close === null || close <= 0) continue;
    bars.push({
      start: stamp * 1000,
      open: num(quote.open?.[index]),
      high: null,
      low: null,
      close,
      volume: null,
    });
  }
  return bars;
}

/** The splits and dividends a listing's chart carries, as dates and terms. */
export interface YahooCorporateActions {
  splits: Array<{ date: string; ratio: number; numerator: number; denominator: number }>;
  dividends: Array<{ exDate: string; amount: number }>;
}

/** An epoch second as a calendar day (UTC), which is how the host dates its actions. */
function dayOf(epoch: number | undefined): string | null {
  return epoch === undefined ? null : new Date(epoch * 1000).toISOString().slice(0, 10);
}

/**
 * A listing's splits and dividends, read from the chart's own `events`: the venue publishes them beside the
 * bars, and asking for `events=div,splits` has always been part of every chart request already.
 */
export async function yahooCorporateActions(symbol: string): Promise<YahooCorporateActions> {
  const chart = await readChart(symbol, "10y", "1d", false);
  const splits = Object.values(chart.events?.splits ?? {}).flatMap((row) => {
    const date = dayOf(row.date);
    const numerator = num(row.numerator);
    const denominator = num(row.denominator);
    if (!date || numerator === null || denominator === null || denominator === 0) return [];
    return [{ date, ratio: numerator / denominator, numerator, denominator }];
  }).sort((left, right) => left.date.localeCompare(right.date));
  const dividends = Object.values(chart.events?.dividends ?? {}).flatMap((row) => {
    const exDate = dayOf(row.date);
    const amount = num(row.amount);
    return !exDate || amount === null || amount <= 0 ? [] : [{ exDate, amount }];
  }).sort((left, right) => left.exDate.localeCompare(right.exDate));
  return { splits, dividends };
}

/** The currency a pair is quoted in, for `getExchangeRate`. */
export async function yahooFxRate(fromCurrency: string): Promise<number> {
  const from = fromCurrency.trim().toUpperCase();
  if (from === "USD") return 1;
  const chart = await readChart(`${from}USD=X`, "1d", "1m", false);
  const price = num(chart.meta.regularMarketPrice) ?? lastClose(chart);
  if (!price || price <= 0) throw new Error(`No USD rate for ${from}`);
  return price;
}

export interface YahooSearchRow {
  symbol: string;
  name: string;
  exchange: string;
  type: string;
  currency?: string;
}

export async function yahooSearch(query: string, limit = 10): Promise<YahooSearchRow[]> {
  const url = `https://query1.finance.yahoo.com/v1/finance/search?q=${encodeURIComponent(query)}&quotesCount=${limit}&newsCount=0`;
  const payload = await fetchJson<{ quotes?: Array<Record<string, unknown>> }>(url, { timeoutMs: 7000 });
  return (payload.quotes ?? []).map((row) => ({
    symbol: String(row.symbol ?? ""),
    name: String(row.longname ?? row.shortname ?? row.symbol ?? ""),
    exchange: String(row.exchange ?? ""),
    type: String(row.quoteType ?? ""),
    currency: typeof row.currency === "string" ? row.currency : undefined,
  })).filter((row) => row.symbol !== "");
}
