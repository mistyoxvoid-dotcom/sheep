import type { CliCommandDef, CliCommandContext } from "gloomberb/types/plugin";
import { brailleChart, formatSigned } from "../braille.ts";
import { readBasis, type PerpVenue } from "../basis.ts";

interface BasisArgs {
  coin: string;
  venue: PerpVenue;
}

/** `BASIS ETH`, `basis BTC`, `basis HL:ETH`, `basis PERP:SOL`. */
export function parseBasisArgs(args: string[]): BasisArgs {
  const raw = (args[0] ?? "ETH").trim();
  const upper = raw.toUpperCase();
  if (upper.startsWith("HL:") || upper.startsWith("HYPERLIQUID:")) {
    return { coin: upper.replace(/^(HL|HYPERLIQUID):/, ""), venue: "hyperliquid" };
  }
  const coin = upper.replace(/^PERP:/, "");
  return { coin, venue: "binance" };
}

function pad(value: string, width: number): string {
  return value.length >= width ? value : value + " ".repeat(width - value.length);
}

export const basisCommand: CliCommandDef = {
  name: "basis",
  description: "Spot versus perpetual basis, funding normalized to a daily rate, and annualized APR",
  help: {
    group: "Sheep",
    usage: ["basis <coin>", "basis HL:ETH"],
    options: [{ flags: "<coin>", description: "A coin, optionally prefixed PERP: (Binance USD-M) or HL: (Hyperliquid)" }],
    examples: ["basis ETH", "basis PERP:SOL", "basis HL:ETH"],
  },
  async execute(args: string[], ctx: CliCommandContext): Promise<void> {
    const { coin, venue } = parseBasisArgs(args);
    const out = (line = "") => process.stdout.write(`${line}\n`);
    let reading;
    try {
      reading = await readBasis(coin, venue);
    } catch (error) {
      ctx.fail(error instanceof Error ? error.message : String(error));
    }
    const history: number[] = [];
    // A short live sample: twelve reads, so the chart is a real series rather than one point.
    for (let index = 0; index < 12; index += 1) {
      try {
        const sample = index === 0 ? reading : await readBasis(coin, venue);
        history.push(sample.basisBps);
      } catch {
        // A single failed sample leaves the series short; it does not fail the command.
      }
      if (index < 11) await new Promise((resolve) => setTimeout(resolve, 1500));
    }

    out("");
    out(`BASIS ${coin}  ${venue === "binance" ? "Binance USD-M" : "Hyperliquid"}`);
    out("");
    out(`  ${pad("SPOT", 8)} ${pad(reading.spot.toFixed(4), 14)} ${reading.spotVenue}`);
    out(`  ${pad("PERP", 8)} ${pad(reading.perp.toFixed(4), 14)} ${reading.perpVenue}`);
    out(`  ${pad("BASIS", 8)} ${pad(`${formatSigned(reading.basisBps, 1)} bps`, 14)} ${formatSigned(reading.basisPercent, 4)}%`);
    out("");
    out("  FUNDING");
    out(`  ${pad("venue", 16)} ${pad("rate", 16)} ${pad("interval", 10)} ${pad("daily", 12)} ${pad("APR", 12)}`);
    out(`  ${pad(reading.perpVenue, 16)} ${pad(`${(reading.fundingRate * 100).toFixed(6)}%`, 16)} ${pad(`${reading.intervalHours}h`, 10)} ${pad(`${formatSigned(reading.fundingDailyPercent, 4)}%`, 12)} ${pad(`${formatSigned(reading.fundingApr, 3)}%`, 12)}`);
    out("");
    out("  SPREAD (bps, last ~20s)");
    for (const line of brailleChart(history, 48, 6)) out(`  ${line}`);
    out("");
    out(`  ${formatSigned(Math.min(...history), 1)} … ${formatSigned(Math.max(...history), 1)} bps`);
    if (reading.nextFundingTime) {
      const minutes = Math.round((reading.nextFundingTime - Date.now()) / 60000);
      out(`  next funding in ${minutes} min`);
    } else {
      out("  settled hourly");
    }
    out("");
  },
};
