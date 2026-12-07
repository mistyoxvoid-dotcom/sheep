import { fetchJson, num, percentOf } from "../http.ts";
import type { Target } from "../symbols.ts";
import type { VenueQuote } from "./binance-spot.ts";

const FUTURES_BASE = "https://fapi.binance.com";

interface FuturesTicker {
  symbol: string;
  priceChange: string;
  priceChangePercent: string;
  lastPrice: string;
  highPrice: string;
  lowPrice: string;
  volume: string;
  quoteVolume: string;
  closeTime: number;
}

interface PremiumIndex {
  symbol: string;
  markPrice: string;
  indexPrice: string;
  lastFundingRate: string;
  nextFundingTime: number;
  time: number;
}

type RawKline = [number, string, string, string, string, string, number, string, number, string, string, string];

export interface FuturesBar {
  start: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

/** Binance's funding interval for a contract, in hours: 8 unless the venue publishes another. */
async function fundingIntervalHours(symbol: string): Promise<number> {
  try {
    const rows = await fetchJson<Array<{ symbol: string; fundingIntervalHours?: number }>>(
      `${FUTURES_BASE}/fapi/v1/fundingInfo`,
      { timeoutMs: 6000 },
    );
    const row = rows.find((entry) => entry.symbol === symbol);
    return row?.fundingIntervalHours && row.fundingIntervalHours > 0 ? row.fundingIntervalHours : 8;
  } catch {
    // An absent or failing list means the venue's default, which is 8 hours.
    return 8;
  }
}

/**
 * Binance USD-M futures.
 *
 * The contract ticker carries no previous close, so the baseline is the last settled daily close from the
 * venue's own klines and the change is computed from it. A contract with no trade price still prices at its
 * mark, and then at its index: a perpetual is never shown at zero because only the index printed.
 */
export async function binanceFuturesQuote(target: Target): Promise<VenueQuote> {
  const [ticker, premium, bars] = await Promise.all([
    fetchJson<FuturesTicker>(`${FUTURES_BASE}/fapi/v1/ticker/24hr?symbol=${encodeURIComponent(target.symbol)}`),
    fetchJson<PremiumIndex>(`${FUTURES_BASE}/fapi/v1/premiumIndex?symbol=${encodeURIComponent(target.symbol)}`),
    binanceFuturesBars(target.symbol, 2),
  ]);
  const last = num(ticker.lastPrice);
  const mark = num(premium.markPrice);
  const index = num(premium.indexPrice);
  const price = pickPositive(last, mark, index);
  if (price === null) throw new Error(`Binance USD-M returned no price for ${target.symbol}`);
  const previous = bars.length >= 2 ? bars[bars.length - 2]?.close ?? null : null;
  const previousClose = previous && previous > 0 ? previous : null;
  const change = previousClose === null ? 0 : price - previousClose;
  return {
    venue: "Binance USD-M",
    price,
    previousClose,
    change,
    changePercent: percentOf(change, previousClose),
    changeBasis: "24h",
    currency: "USD",
    lastUpdated: ticker.closeTime || premium.time || Date.now(),
    high: num(ticker.highPrice) ?? undefined,
    low: num(ticker.lowPrice) ?? undefined,
    volume: num(ticker.volume) ?? undefined,
    name: target.symbol,
    mark: mark ?? undefined,
    indexPrice: index ?? undefined,
    fundingRate: num(premium.lastFundingRate) ?? undefined,
    nextFundingTime: premium.nextFundingTime || undefined,
  };
}

/** One request is capped at 1500 bars; a 5Y range needs more than that. */
const MAX_KLINE_PAGE = 1500;
/** Enough pages for any range this source asks for, without an unbounded loop. */
const MAX_KLINE_BARS = 5000;

/**
 * Daily bars, oldest first; the last bar is the in-progress UTC day.
 *
 * Pages backwards (`endTime` = the oldest bar already read) so a range longer than one response is
 * complete instead of stopping at the page limit.
 */
export async function binanceFuturesBars(symbol: string, limit: number): Promise<FuturesBar[]> {
  const wanted = Math.min(Math.max(limit, 2), MAX_KLINE_BARS);
  const pages: RawKline[] = [];
  let endTime: number | undefined;
  while (pages.length < wanted) {
    const take = Math.min(MAX_KLINE_PAGE, wanted - pages.length);
    const query = `symbol=${encodeURIComponent(symbol)}&interval=1d&limit=${take}`
      + (endTime === undefined ? "" : `&endTime=${endTime}`);
    const page = await fetchJson<RawKline[]>(`${FUTURES_BASE}/fapi/v1/klines?${query}`);
    if (page.length === 0) break;
    pages.unshift(...page);
    endTime = Number(page[0]![0]) - 1;
    if (page.length < take) break;
  }
  const byStart = new Map<number, RawKline>();
  for (const row of pages) byStart.set(Number(row[0]), row);
  return [...byStart.values()]
    .sort((left, right) => Number(left[0]) - Number(right[0]))
    .slice(-wanted)
    .map((row) => ({
      start: Number(row[0]),
      open: Number(row[1]),
      high: Number(row[2]),
      low: Number(row[3]),
      close: Number(row[4]),
      volume: Number(row[5]),
    }));
}

export interface FundingSnapshot {
  /** The rate the venue last settled, as a fraction of notional for one interval. */
  rate: number;
  intervalHours: number;
  /** The venue's published schedule for the next settlement. */
  nextFundingTime: number | null;
  /** Settlement times it still has to make today, used to annualize exactly what is charged. */
  settlementsPerDay: number;
}

/**
 * The funding a contract charges now: the last settled rate, its interval, and the venue's next settlement.
 * Annualizing multiplies by settlements per day and days per year, so an 8-hour contract is rate × 3 × 365
 * and a 1-hour contract rate × 24 × 365.
 */
export async function binanceFuturesFunding(symbol: string): Promise<FundingSnapshot> {
  const [premium, intervalHours] = await Promise.all([
    fetchJson<PremiumIndex>(`${FUTURES_BASE}/fapi/v1/premiumIndex?symbol=${encodeURIComponent(symbol)}`),
    fundingIntervalHours(symbol),
  ]);
  const rate = num(premium.lastFundingRate);
  if (rate === null) throw new Error(`Binance USD-M returned no funding rate for ${symbol}`);
  return {
    rate,
    intervalHours,
    nextFundingTime: premium.nextFundingTime || null,
    settlementsPerDay: 24 / intervalHours,
  };
}

function pickPositive(...values: Array<number | null>): number | null {
  for (const value of values) {
    if (value !== null && value > 0) return value;
  }
  return null;
}
