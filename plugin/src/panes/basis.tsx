import { useEffect, useState } from "react";
import { Box, Text } from "gloomberb/ui";
import type { PaneProps } from "gloomberb/types/plugin";
import { brailleChart, formatSigned } from "../braille.ts";
import { readBasis, type BasisReading, type PerpVenue } from "../basis.ts";

const COINS = ["BTC", "ETH", "SOL", "XRP", "DOGE"];
const REFRESH_MS = 5000;
const HISTORY_POINTS = 40;

interface State {
  coin: string;
  venue: PerpVenue;
  reading: BasisReading | null;
  history: number[];
  error: string | null;
}

/**
 * BASIS: spot against perpetual, live.
 *
 * The regular price is the perp's own last, the funding is shown at the venue's own interval and as a
 * daily and annual figure (an hourly Hyperliquid rate and an 8-hourly Binance rate are not comparable
 * until normalized), and the braille chart tracks the spread in basis points over the last few minutes.
 */
export function BasisPane({ width, height }: PaneProps) {
  const [state, setState] = useState<State>({ coin: "ETH", venue: "binance", reading: null, history: [], error: null });

  useEffect(() => {
    let cancelled = false;
    const tick = async () => {
      try {
        const reading = await readBasis(state.coin, state.venue);
        if (cancelled) return;
        setState((current) => ({
          ...current,
          reading,
          error: null,
          history: [...current.history, reading.basisBps].slice(-HISTORY_POINTS),
        }));
      } catch (error) {
        if (cancelled) return;
        setState((current) => ({ ...current, error: error instanceof Error ? error.message : String(error) }));
      }
    };
    void tick();
    const timer = setInterval(() => void tick(), REFRESH_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [state.coin, state.venue]);

  const reading = state.reading;
  const chartWidth = Math.max(10, Math.min(width - 4, 60));
  const chart = brailleChart(state.history, chartWidth, 5);

  return (
    <Box width={width} height={height} flexDirection="column" padding={1}>
      <Text>{`BASIS  ${state.coin}  ${state.venue === "binance" ? "Binance USD-M" : "Hyperliquid"}`}</Text>
      {state.error ? <Text>{state.error}</Text> : null}
      {!reading && !state.error ? <Text>Reading spot and perpetual…</Text> : null}
      {reading ? (
        <Box flexDirection="column">
          <Text>{`SPOT   ${reading.spot.toFixed(2)}  (${reading.spotVenue})`}</Text>
          <Text>{`PERP   ${reading.perp.toFixed(2)}  (${reading.perpVenue})  ${formatSigned(reading.changePercent)}% 24h`}</Text>
          <Text>{`BASIS  ${formatSigned(reading.basisBps, 1)} bps  (${formatSigned(reading.basisPercent, 3)}%)`}</Text>
          <Text>{`FUND   ${(reading.fundingRate * 100).toFixed(5)}% / ${reading.intervalHours}h  =  ${formatSigned(reading.fundingDailyPercent, 4)}% a day  ·  ${formatSigned(reading.fundingApr, 3)}% APR`}</Text>
          <Text>{`NEXT   ${nextFunding(reading)}`}</Text>
          <Text> </Text>
          <Text>SPREAD BPS</Text>
          {chart.map((line, index) => <Text key={index}>{line || " "}</Text>)}
          <Text> </Text>
          <Text>{`spot ${reading.spotVenue} · perp ${reading.perpVenue} · funding normalized to a daily rate`}</Text>
        </Box>
      ) : null}
    </Box>
  );
}

function nextFunding(reading: BasisReading): string {
  if (!reading.nextFundingTime) return "hourly (Hyperliquid settles every hour)";
  const minutes = Math.round((reading.nextFundingTime - reading.at) / 60000);
  return minutes <= 0 ? "settling now" : `in ${minutes} min`;
}

/** The coins the pane can show, and the venues each can read, for a pane menu or a test. */
export const BASIS_COINS = COINS;
