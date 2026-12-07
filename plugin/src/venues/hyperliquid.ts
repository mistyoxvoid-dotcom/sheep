import { num, percentOf, postJson } from "../http.ts";
import type { Target } from "../symbols.ts";
import type { VenueQuote } from "./binance-spot.ts";

const HL_INFO = "https://api.hyperliquid.xyz/info";

interface HlAssetCtx {
  funding: string;
  openInterest: string;
  prevDayPx: string;
  dayNtlVlm: string;
  premium: string;
  oraclePx: string;
  markPx: string;
  midPx: string | null;
  dayBaseVlm?: string;
}

interface HlMeta {
  universe: Array<{ name: string; szDecimals: number; maxLeverage: number; onlyIsolated?: boolean }>;
}

interface HlCandle {
  t: number;
  T: number;
  s: string;
  i: string;
  o: string;
  c: string;
  h: string;
  l: string;
  v: string;
  n: number;
}

/** One read of every asset's context, shared by a burst of quote reads for a few seconds. */
let ctxCache: { at: number; meta: HlMeta; ctxs: HlAssetCtx[] } | null = null;
const CTX_TTL_MS = 3000;

async function assetContexts(): Promise<{ meta: HlMeta; ctxs: HlAssetCtx[] }> {
  if (ctxCache && Date.now() - ctxCache.at < CTX_TTL_MS) return ctxCache;
  const [meta, ctxs] = await postJson<[HlMeta, HlAssetCtx[]]>(HL_INFO, { type: "metaAndAssetCtxs" });
  ctxCache = { at: Date.now(), meta, ctxs };
  return ctxCache;
}

/** The index of a coin in the venue's universe: both arrays are in that order. */
function assetIndex(meta: HlMeta, coin: string): number {
  const exact = meta.universe.findIndex((asset) => asset.name === coin);
  if (exact >= 0) return exact;
  const upper = meta.universe.findIndex((asset) => asset.name.toUpperCase() === coin.toUpperCase());
  return upper;
}

/**
 * Hyperliquid's perpetual.
 *
 * `prevDayPx` is the venue's own price 24 hours back (the open of the hour that starts the trailing day), so
 * the change is `midPx or markPx` against it. Funding is charged hourly there, which the basis pane
 * annualizes at 24 settlements a day.
 */
export async function hyperliquidQuote(target: Target): Promise<VenueQuote> {
  const { meta, ctxs } = await assetContexts();
  const index = assetIndex(meta, target.symbol);
  const ctx = index >= 0 ? ctxs[index] : undefined;
  if (!ctx) throw new Error(`Hyperliquid has no market ${target.symbol}`);
  const mark = num(ctx.markPx);
  const mid = num(ctx.midPx);
  const price = pickPositive(mid, mark, num(ctx.oraclePx));
  if (price === null) throw new Error(`Hyperliquid returned no price for ${target.symbol}`);
  const previousClose = num(ctx.prevDayPx);
  const change = previousClose === null ? 0 : price - previousClose;
  return {
    venue: "Hyperliquid",
    price,
    previousClose,
    change,
    changePercent: percentOf(change, previousClose),
    changeBasis: "24h",
    currency: "USD",
    lastUpdated: Date.now(),
    volume: num(ctx.dayBaseVlm) ?? undefined,
    name: target.symbol,
    mark: mark ?? undefined,
    indexPrice: num(ctx.oraclePx) ?? undefined,
    fundingRate: num(ctx.funding) ?? undefined,
  };
}

export interface HlFunding {
  rate: number;
  intervalHours: number;
  settlementsPerDay: number;
  openInterest: number | null;
}

/** The hourly funding rate Hyperliquid charges on a coin right now. */
export async function hyperliquidFunding(coin: string): Promise<HlFunding> {
  const { meta, ctxs } = await assetContexts();
  const index = assetIndex(meta, coin);
  const ctx = index >= 0 ? ctxs[index] : undefined;
  const rate = ctx ? num(ctx.funding) : null;
  if (!ctx || rate === null) throw new Error(`Hyperliquid has no funding for ${coin}`);
  return { rate, intervalHours: 1, settlementsPerDay: 24, openInterest: num(ctx.openInterest) };
}

/** Hourly candles covering `hours` back from now, oldest first. */
export async function hyperliquidHourlyBars(coin: string, hours: number): Promise<Array<{ start: number; close: number }>> {
  const endTime = Date.now();
  const startTime = endTime - hours * 60 * 60 * 1000;
  const rows = await postJson<HlCandle[]>(HL_INFO, {
    type: "candleSnapshot",
    req: { coin, interval: "1h", startTime, endTime },
  });
  return rows
    .map((row) => ({ start: row.t, close: Number(row.c) }))
    .filter((row) => Number.isFinite(row.close) && row.close > 0)
    .sort((left, right) => left.start - right.start);
}

/**
 * Daily bars, read as the venue's own daily candles.
 *
 * Building them from hourly candles capped a 1Y or 5Y chart at the 5000-candle snapshot limit: that is
 * about 208 days of hourly bars, so every long range drew the same six months. The daily interval asks
 * for one candle per day instead, which fits years of history in a single snapshot.
 */
export async function hyperliquidDailyBars(coin: string, days: number): Promise<Array<{ start: number; close: number }>> {
  const endTime = Date.now();
  const startTime = endTime - days * 86_400_000;
  const rows = await postJson<HlCandle[]>(HL_INFO, {
    type: "candleSnapshot",
    req: { coin, interval: "1d", startTime, endTime },
  });
  return rows
    .map((row) => ({ start: row.t, close: Number(row.c) }))
    .filter((row) => Number.isFinite(row.close) && row.close > 0)
    .sort((left, right) => left.start - right.start);
}

function pickPositive(...values: Array<number | null>): number | null {
  for (const value of values) {
    if (value !== null && value > 0) return value;
  }
  return null;
}
