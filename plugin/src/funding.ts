import { binanceFuturesFunding } from "./venues/binance-futures.ts";
import { hyperliquidFunding } from "./venues/hyperliquid.ts";
import type { Target } from "./symbols.ts";

/**
 * Funding, normalized so venues with different settlement schedules are comparable.
 *
 * A rate is a fraction of notional charged once per `intervalHours`. Annualizing it is
 * `rate × settlementsPerDay × 365`; expressing it as a percentage is one more ×100. An 8-hour
 * contract settles 3 times a day, so 0.00001513 annualizes to 1.6567% and a 1-hour Hyperliquid
 * market settles 24 times, so the same rate is 8× the annual figure. Comparing rates without
 * this normalization is the mistake that makes Hyperliquid look 8× richer than Binance.
 */
export interface FundingRead {
  venue: string;
  rate: number;
  intervalHours: number;
  settlementsPerDay: number;
  nextFundingTime: number | null;
  openInterest?: number | null;
}

export const DAYS_PER_YEAR = 365;

/** Percent charged per day at this rate and schedule. */
export function dailyPercent(rate: number, settlementsPerDay: number): number {
  return rate * settlementsPerDay * 100;
}

/** Percent a year at this rate and schedule. */
export function annualizedPercent(rate: number, settlementsPerDay: number): number {
  return dailyPercent(rate, settlementsPerDay) * DAYS_PER_YEAR;
}

/** The funding a perpetual charges now, from whichever venue the listing names. */
export async function readFunding(target: Target): Promise<FundingRead> {
  if (target.venue === "hyperliquid") {
    const read = await hyperliquidFunding(target.symbol);
    return {
      venue: "Hyperliquid",
      rate: read.rate,
      intervalHours: read.intervalHours,
      settlementsPerDay: read.settlementsPerDay,
      nextFundingTime: null,
      openInterest: read.openInterest,
    };
  }
  const read = await binanceFuturesFunding(target.symbol);
  return {
    venue: "Binance USD-M",
    rate: read.rate,
    intervalHours: read.intervalHours,
    settlementsPerDay: read.settlementsPerDay,
    nextFundingTime: read.nextFundingTime,
  };
}
