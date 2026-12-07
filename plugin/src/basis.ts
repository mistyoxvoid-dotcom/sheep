import { annualizedPercent, dailyPercent, readFunding } from "./funding.ts";
import { targetOf } from "./symbols.ts";
import { binanceFuturesQuote } from "./venues/binance-futures.ts";
import { binanceSpotQuote, type VenueQuote } from "./venues/binance-spot.ts";
import { hyperliquidQuote } from "./venues/hyperliquid.ts";

export type PerpVenue = "binance" | "hyperliquid";

export interface BasisReading {
  /** The contract as asked, e.g. `PERP:ETH` or `HL:ETH`. */
  listing: string;
  coin: string;
  spot: number;
  spotVenue: string;
  perp: number;
  perpVenue: string;
  mark?: number;
  indexPrice?: number;
  previousClose?: number | null;
  changePercent: number;
  /** Perp minus spot, in the quote currency. */
  basis: number;
  basisBps: number;
  basisPercent: number;
  fundingRate: number;
  intervalHours: number;
  /** Percent a day at the venue's own settlement schedule. */
  fundingDailyPercent: number;
  /** Percent a year, normalized across schedules. */
  fundingApr: number;
  nextFundingTime: number | null;
  at: number;
}

/** The contract symbol a coin trades as on the venue. */
export function contractFor(coin: string, venue: PerpVenue): string {
  const upper = coin.trim().toUpperCase();
  if (venue === "hyperliquid") return upper;
  return /(USDT|USDC|BUSD|FDUSD|TUSD)$/.test(upper) ? upper : `${upper}USDT`;
}

/**
 * The spot leg a basis read compares against: the contract's own pair, so `PERP:BTCUSDT` stays
 * BTCUSDT instead of asking the venue for a BTCUSDTUSDT that does not exist.
 */
export function spotTargetFor(coin: string): ReturnType<typeof targetOf> {
  const upper = coin.trim().toUpperCase().replace(/^PERP:/, "").replace(/^HL:/, "");
  return targetOf(contractFor(upper, "binance"), "BINANCE-SPOT");
}

/**
 * Reads spot and perpetual side by side and normalizes the funding.
 *
 * Basis is perp minus spot in basis points (1 bp = 0.01%), so a perp trading 3 dollars above a
 * 1500 dollar spot is +20 bps. Funding is reported at the venue's own interval and ALSO as a
 * daily and annual figure, because 0.01% an hour and 0.01% every 8 hours are the same number and
 * a very different cost.
 */
export async function readBasis(coin: string, venue: PerpVenue = "binance"): Promise<BasisReading> {
  const upper = coin.trim().toUpperCase().replace(/^PERP:/, "").replace(/^HL:/, "");
  const spotTarget = spotTargetFor(upper);
  const perpSymbol = contractFor(upper, venue);
  const perpTarget = venue === "hyperliquid"
    ? targetOf(perpSymbol, "HYPERLIQUID")
    : targetOf(perpSymbol, "BINANCE");
  if (!spotTarget || !perpTarget) throw new Error(`Cannot read ${coin} on ${venue}`);

  const [spot, perp, funding] = await Promise.all([
    binanceSpotQuote(spotTarget),
    venue === "hyperliquid" ? hyperliquidQuote(perpTarget) : binanceFuturesQuote(perpTarget),
    readFunding(perpTarget),
  ]);
  return buildBasis({
    listing: venue === "hyperliquid" ? `HL:${upper}` : `PERP:${upper}`,
    coin: upper,
    spot: spot.price,
    spotVenue: spot.venue,
    perp: perp.price,
    perpVenue: perp.venue,
    mark: perp.mark,
    indexPrice: perp.indexPrice,
    previousClose: perp.previousClose,
    changePercent: perp.changePercent,
    fundingRate: funding.rate,
    intervalHours: funding.intervalHours,
    settlementsPerDay: funding.settlementsPerDay,
    nextFundingTime: funding.nextFundingTime,
    at: Date.now(),
  });
}

/** The arithmetic, split out so it can be tested without a network. */
export function buildBasis(input: {
  listing: string;
  coin: string;
  spot: number;
  spotVenue: string;
  perp: number;
  perpVenue: string;
  mark?: number;
  indexPrice?: number;
  previousClose?: number | null;
  changePercent: number;
  fundingRate: number;
  intervalHours: number;
  settlementsPerDay: number;
  nextFundingTime: number | null;
  at: number;
}): BasisReading {
  const basis = input.perp - input.spot;
  const basisPercent = input.spot > 0 ? (basis / input.spot) * 100 : 0;
  return {
    listing: input.listing,
    coin: input.coin,
    spot: input.spot,
    spotVenue: input.spotVenue,
    perp: input.perp,
    perpVenue: input.perpVenue,
    mark: input.mark,
    indexPrice: input.indexPrice,
    previousClose: input.previousClose,
    changePercent: input.changePercent,
    basis,
    basisBps: basisPercent * 100,
    basisPercent,
    fundingRate: input.fundingRate,
    intervalHours: input.intervalHours,
    fundingDailyPercent: dailyPercent(input.fundingRate, input.settlementsPerDay),
    fundingApr: annualizedPercent(input.fundingRate, input.settlementsPerDay),
    nextFundingTime: input.nextFundingTime,
    at: input.at,
  };
}

/** A compact one-line summary, the form a CLI or a status widget shows. */
export function basisLine(reading: BasisReading): string {
  const bps = `${reading.basisBps >= 0 ? "+" : ""}${reading.basisBps.toFixed(1)} bps`;
  const apr = `${reading.fundingApr >= 0 ? "+" : ""}${reading.fundingApr.toFixed(3)}% APR`;
  return `${reading.coin} spot ${reading.spot.toFixed(2)} · perp ${reading.perp.toFixed(2)} · ${bps} · ${apr}`;
}

/** Spot and perp mid prices, for a spread series. */
export async function basisSeries(coin: string, venue: PerpVenue, points: number): Promise<Array<{ at: number; spreadBps: number }>> {
  const upper = coin.trim().toUpperCase();
  const series: Array<{ at: number; spreadBps: number }> = [];
  for (let index = 0; index < points; index += 1) {
    const reading = await readBasis(upper, venue);
    series.push({ at: reading.at, spreadBps: reading.basisBps });
    if (index < points - 1) await new Promise((resolve) => setTimeout(resolve, 2000));
  }
  return series;
}

export type { VenueQuote };
