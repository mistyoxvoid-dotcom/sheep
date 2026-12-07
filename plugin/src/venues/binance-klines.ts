import { fetchJson } from "../http.ts";

/** A kline as the venue sends it: open time, then open, high, low, close and volume as strings. */
type RawKline = [number, string, string, string, string, string, number, string, number, string, string, string];

/** A daily bar, oldest first; the last one is the in-progress UTC day. */
export interface DailyBar {
  start: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

/** Enough bars for any range this source asks for, without an unbounded loop. */
const MAX_BARS = 5000;

/**
 * Bars from a Binance klines endpoint, oldest first, at the interval asked for (`1d` unless a chart wants
 * finer bars).
 *
 * One response carries at most `pageSize` bars (1000 spot, 1500 USD-M), under three years of daily candles, so a
 * longer range walks backwards: each page asks for the bars ending just before the oldest one already read.
 * Without that walk every 5Y and ALL chart stopped at the first page.
 */
export async function pagedKlines(
  url: string, symbol: string, limit: number, pageSize: number, interval = "1d",
): Promise<DailyBar[]> {
  const wanted = Math.min(Math.max(limit, 2), MAX_BARS);
  const rows: RawKline[] = [];
  let before: number | null = null;
  while (rows.length < wanted) {
    const take = Math.min(pageSize, wanted - rows.length);
    const query: string = `symbol=${encodeURIComponent(symbol)}&interval=${encodeURIComponent(interval)}&limit=${take}`
      + (before === null ? "" : `&endTime=${before}`);
    const page: RawKline[] = await fetchJson<RawKline[]>(`${url}?${query}`);
    if (page.length === 0) break;
    rows.unshift(...page);
    // A short page is the venue saying it has no earlier history.
    if (page.length < take) break;
    before = page[0]![0] - 1;
  }
  return rows.map(([start, open, high, low, close, volume]) => ({
    start,
    open: Number(open),
    high: Number(high),
    low: Number(low),
    close: Number(close),
    volume: Number(volume),
  }));
}
