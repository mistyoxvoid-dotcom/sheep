import { fetchJson, num, percentOf } from "../http.ts";
import type { Target } from "../symbols.ts";

/** A price as one venue reports it, before it becomes a host quote. */
export interface VenueQuote {
  venue: string;
  price: number;
  previousClose: number | null;
  change: number;
  changePercent: number;
  /**
   * `24h` when the change is against a rolling 24-hour reference (crypto). Null when it is against the
   * previous session's close, which is the ordinary daily change: the host reads the literal `"none"` as
   * "no valid reference" and hides the move, so a daily baseline leaves this unset.
   */
  changeBasis: "24h" | null;
  currency: string;
  lastUpdated: number;
  high?: number;
  low?: number;
  volume?: number;
  name?: string;
  /** Perpetual-only facts, filled by the futures venue. */
  mark?: number;
  indexPrice?: number;
  fundingRate?: number;
  nextFundingTime?: number;
  marketState?: string;
  /** Exchange-local date (YYYY-MM-DD) of `previousClose`: the session that close belongs to. */
  previousCloseDate?: string;
  /** `history` when the baseline came from settled daily bars rather than the venue's snapshot field. */
  previousCloseSource?: "history";
  /** A print outside the regular session, kept beside the regular price rather than replacing it. */
  extended?: { price: number; change: number; changePercent: number; session: "pre" | "post" };
}

interface SpotTicker {
  symbol: string;
  priceChange: string;
  priceChangePercent: string;
  prevClosePrice: string;
  lastPrice: string;
  highPrice: string;
  lowPrice: string;
  volume: string;
  quoteVolume: string;
  closeTime: number;
}

const SPOT_BASE = "https://api.binance.com";

/**
 * Binance Spot.
 *
 * `prevClosePrice` is the venue's own rolling 24-hour reference, so the venue's `priceChangePercent` is the
 * change it publishes and the one this quote reports: the numbers match digit for digit because nothing is
 * recomputed here. It moves between reads; that is the field's meaning, not a fault.
 */
export async function binanceSpotQuote(target: Target): Promise<VenueQuote> {
  const ticker = await fetchJson<SpotTicker>(
    `${SPOT_BASE}/api/v3/ticker/24hr?symbol=${encodeURIComponent(target.symbol)}`,
  );
  const price = num(ticker.lastPrice) ?? 0;
  const previousClose = num(ticker.prevClosePrice);
  const change = num(ticker.priceChange) ?? (previousClose === null ? 0 : price - previousClose);
  const changePercent = num(ticker.priceChangePercent) ?? percentOf(change, previousClose);
  if (!(price > 0)) throw new Error(`Binance Spot returned no price for ${target.symbol}`);
  return {
    venue: "Binance Spot",
    price,
    previousClose,
    change,
    changePercent,
    changeBasis: "24h",
    currency: "USD",
    lastUpdated: ticker.closeTime || Date.now(),
    high: num(ticker.highPrice) ?? undefined,
    low: num(ticker.lowPrice) ?? undefined,
    volume: num(ticker.volume) ?? undefined,
    name: target.symbol,
  };
}

export interface SpotBar {
  start: number;
  close: number;
  open: number;
  high: number;
  low: number;
  volume: number;
}

type RawKline = [number, string, string, string, string, string, number, string, number, string, string, string];

/** Daily bars, oldest first; the last bar is the in-progress UTC day. */
export async function binanceSpotBars(symbol: string, limit: number): Promise<SpotBar[]> {
  const rows = await fetchJson<RawKline[]>(
    `${SPOT_BASE}/api/v3/klines?symbol=${encodeURIComponent(symbol)}&interval=1d&limit=${Math.min(Math.max(limit, 2), 1000)}`,
  );
  return rows.map((row) => ({
    start: row[0],
    open: Number(row[1]),
    high: Number(row[2]),
    low: Number(row[3]),
    close: Number(row[4]),
    volume: Number(row[5]),
  }));
}

/** The settled daily close before the current UTC day, which is a true daily baseline. */
export async function binanceSpotPreviousDailyClose(symbol: string): Promise<number | null> {
  const bars = await binanceSpotBars(symbol, 2);
  const previous = bars.length >= 2 ? bars[bars.length - 2] : undefined;
  return previous && previous.close > 0 ? previous.close : null;
}
