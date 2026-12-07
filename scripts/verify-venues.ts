/**
 * Proves the numbers, ticker by ticker.
 *
 * For each listing this asks THIS plugin for a quote and then asks the venue directly, in a separate code
 * path that shares nothing with the plugin's adapters, and compares price, previous close and percent
 * change. A quote that says "live" while carrying a week-old baseline fails here, which is the whole point.
 *
 *   bun scripts/verify-venues.ts            all tickers
 *   bun scripts/verify-venues.ts --quiet    only mismatches and the summary
 */

import { createIndependentProvider, resetCaches } from "../plugin/src/provider.ts";

const BINANCE = "https://api.binance.com";
const FUTURES = "https://fapi.binance.com";
const HYPERLIQUID = "https://api.hyperliquid.xyz/info";
const YAHOO = "https://query1.finance.yahoo.com/v8/finance/chart";

/** Percent change must land inside this, or the row is a failure. */
const PCT_TOLERANCE = 0.05;
/** A price read a second earlier can drift; this is drift, not a wrong price. */
const PRICE_TOLERANCE_PCT = 0.1;

interface VenueFacts {
  price: number | null;
  previousClose: number | null;
  changePercent: number | null;
  /** How the venue labels the numbers, for the evidence column. */
  note: string;
}

interface Row {
  ticker: string;
  venue: string;
  ours: { price: number; previousClose: number | null; changePercent: number; providerId?: string; ageMs: number };
  venueFacts: VenueFacts;
  /** How far the venue's own reference moved across the read window, in percentage points. */
  driftPP: number;
  /** The row differed only by one price tick between the two reads, with the same baseline. */
  tickOnly: boolean;
  status: "ok" | "FAIL";
  detail: string;
}

const UA = { "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)" };

async function json<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, { headers: UA, ...init });
  if (!response.ok) throw new Error(`${new URL(url).host} ${response.status}`);
  return await response.json() as T;
}

/** Binance Spot: the venue publishes its own 24-hour reference and percent. */
async function spotFacts(symbol: string): Promise<VenueFacts> {
  const t = await json<Record<string, string>>(`${BINANCE}/api/v3/ticker/24hr?symbol=${symbol}`);
  return {
    price: Number(t.lastPrice),
    previousClose: Number(t.prevClosePrice),
    changePercent: Number(t.priceChangePercent),
    note: "ticker24hr.prevClosePrice + priceChangePercent",
  };
}

/** Binance USD-M: no previous close in the ticker, so the settled daily close is the baseline. */
async function futuresFacts(symbol: string): Promise<VenueFacts> {
  const [t, klines] = await Promise.all([
    json<Record<string, string>>(`${FUTURES}/fapi/v1/ticker/24hr?symbol=${symbol}`),
    json<unknown[][]>(`${FUTURES}/fapi/v1/klines?symbol=${symbol}&interval=1d&limit=2`),
  ]);
  const price = Number(t.lastPrice);
  const settled = klines.length >= 2 ? Number(klines[klines.length - 2]![4] as string) : null;
  return {
    price,
    previousClose: settled,
    changePercent: settled ? ((price - settled) / settled) * 100 : null,
    note: "ticker24hr.lastPrice + klines[1d][-2].close",
  };
}

/** Hyperliquid: prevDayPx is the venue's own 24-hour reference. */
async function hyperliquidFacts(coin: string): Promise<VenueFacts> {
  const [meta, ctxs] = await json<[unknown, Array<Record<string, string|null>>]>(HYPERLIQUID, {
    method: "POST",
    headers: { ...UA, "Content-Type": "application/json" },
    body: JSON.stringify({ type: "metaAndAssetCtxs" }),
  });
  const universe = (meta as { universe: Array<{ name: string }> }).universe;
  const index = universe.findIndex((asset) => asset.name === coin);
  const ctx = ctxs[index];
  if (!ctx) throw new Error(`Hyperliquid has no ${coin}`);
  const price = Number(ctx.midPx ?? ctx.markPx);
  const previousClose = Number(ctx.prevDayPx);
  return {
    price,
    previousClose,
    changePercent: ((price - previousClose) / previousClose) * 100,
    note: "metaAndAssetCtxs midPx + prevDayPx",
  };
}

/** Yahoo: the one-day chart's previous close is the baseline; a five-day chart's is a week old. */
async function yahooFacts(symbol: string): Promise<VenueFacts> {
  const payload = await json<{ chart: { result?: Array<{ meta: Record<string, number|null> }> } }>(
    `${YAHOO}/${encodeURIComponent(symbol)}?range=1d&interval=1m&includePrePost=true`,
  );
  const meta = payload.chart.result?.[0]?.meta;
  if (!meta) throw new Error(`Yahoo has no ${symbol}`);
  const price = Number(meta.regularMarketPrice);
  const previousClose = Number(meta.chartPreviousClose);
  return {
    price,
    previousClose,
    changePercent: ((price - previousClose) / previousClose) * 100,
    note: "chart(1d).regularMarketPrice + chartPreviousClose",
  };
}

interface Target {
  label: string;
  /** What the CLI would be asked for. */
  ticker: string;
  exchange: string;
  venue: string;
  facts: () => Promise<VenueFacts>;
}

const EQUITIES = ["AAPL", "MSFT", "NVDA", "JPM", "XOM", "TSLA", "BRK-B", "KO"];
const ETFS = ["SPY", "QQQ", "DIA", "IWM"];
const INDICES = ["^GSPC", "^IXIC", "^DJI", "^VIX", "^TNX", "^RUT"];
const SPOT = ["BTCUSDT", "ETHUSDT", "SOLUSDT", "XRPUSDT", "DOGEUSDT", "BNBUSDT", "LINKUSDT"];
const PERPS = ["BTC", "ETH", "SOL", "XRP", "DOGE", "BNB", "LINK", "ADA"];
const HYPERLIQUID_COINS = ["BTC", "ETH", "SOL", "XRP", "DOGE", "HYPE"];

const targets: Target[] = [
  ...EQUITIES.map((symbol) => ({ label: symbol, ticker: symbol, exchange: "", venue: "Yahoo", facts: () => yahooFacts(symbol) })),
  ...ETFS.map((symbol) => ({ label: symbol, ticker: symbol, exchange: "", venue: "Yahoo", facts: () => yahooFacts(symbol) })),
  ...INDICES.map((symbol) => ({ label: symbol, ticker: symbol, exchange: "", venue: "Yahoo", facts: () => yahooFacts(symbol) })),
  { label: "EURUSD=X", ticker: "EURUSD=X", exchange: "", venue: "Yahoo", facts: () => yahooFacts("EURUSD=X") },
  ...SPOT.map((symbol) => ({ label: symbol, ticker: symbol, exchange: "", venue: "Binance Spot", facts: () => spotFacts(symbol) })),
  ...PERPS.map((coin) => ({
    label: `PERP:${coin}`,
    ticker: `${coin}USDT`,
    exchange: "BINANCE",
    venue: "Binance USD-M",
    facts: () => futuresFacts(`${coin}USDT`),
  })),
  ...HYPERLIQUID_COINS.map((coin) => ({
    label: `HL:${coin}`,
    ticker: coin,
    exchange: "HYPERLIQUID",
    venue: "Hyperliquid",
    facts: () => hyperliquidFacts(coin),
  })),
];

const provider = createIndependentProvider();
const quiet = process.argv.includes("--quiet");
const rows: Row[] = [];

/**
 * Reads the venue before and after our own read.
 *
 * Binance's spot previous close is recomputed on every tick as (price − 24h), so it moves between two reads
 * a second apart, and a Hyperliquid mid moves with the book. Bracketing the read is how the same moment is
 * compared: our number has to fall inside the window the venue itself printed around it. Nothing is excused
 * by this: a baseline a week old (the old Yahoo bug) is outside any window like this one.
 */
for (const target of targets) {
  let tickOnly = false;
  try {
    const before = await target.facts();
    resetCaches();
    const startedAt = Date.now();
    const quote = await provider.getQuote(target.ticker, target.exchange || undefined);
    const ageMs = Date.now() - (quote.lastUpdated ?? startedAt);
    const after = await target.facts();

    const low = (a: number | null, b: number | null) => (a === null ? b : b === null ? a : Math.min(a, b));
    const high = (a: number | null, b: number | null) => (a === null ? b : b === null ? a : Math.max(a, b));
    const priceLow = low(before.price, after.price);
    const priceHigh = high(before.price, after.price);
    const prevLow = low(before.previousClose, after.previousClose);
    const prevHigh = high(before.previousClose, after.previousClose);
    const pctLow = low(before.changePercent, after.changePercent);
    const pctHigh = high(before.changePercent, after.changePercent);

    const driftPP = before.changePercent !== null && after.changePercent !== null
      ? Math.abs(after.changePercent - before.changePercent)
      : 0;
    const problems: string[] = [];
    if (priceLow === null || priceHigh === null) {
      problems.push("venue returned no price");
    } else if (quote.price < priceLow * (1 - PRICE_TOLERANCE_PCT / 100) || quote.price > priceHigh * (1 + PRICE_TOLERANCE_PCT / 100)) {
      problems.push(`price ${money(quote.price)} outside venue ${money(priceLow)}–${money(priceHigh)}`);
    }
    if (quote.previousClose !== undefined && prevLow !== null && prevHigh !== null) {
      const outside = quote.previousClose < prevLow * (1 - PRICE_TOLERANCE_PCT / 100)
        || quote.previousClose > prevHigh * (1 + PRICE_TOLERANCE_PCT / 100);
      if (outside) problems.push(`prevClose ${money(quote.previousClose)} outside venue ${money(prevLow)}–${money(prevHigh)}`);
    }
    const priceInWindow = priceLow !== null && priceHigh !== null
      && quote.price >= priceLow * (1 - PRICE_TOLERANCE_PCT / 100)
      && quote.price <= priceHigh * (1 + PRICE_TOLERANCE_PCT / 100);
    // The claim being verified is that the change uses the venue's own baseline, not a stale one. That is
    // measured exactly by recomputing the venue's formula at OUR price: if the two agree, the only
    // difference left is the price moving between the two reads. A week-old baseline fails this by miles;
    // one tick on a 13-cent asset (0.08pp) does not.
    const venuePrev = prevLow ?? prevHigh;
    const pctAtOurPrice = venuePrev ? ((quote.price - venuePrev) / venuePrev) * 100 : null;
    const formulaDelta = pctAtOurPrice === null ? Number.POSITIVE_INFINITY : Math.abs(quote.changePercent - pctAtOurPrice);
    if (pctAtOurPrice !== null) {
      const windowOk = pctLow !== null && pctHigh !== null
        && quote.changePercent >= pctLow - PCT_TOLERANCE && quote.changePercent <= pctHigh + PCT_TOLERANCE;
      const formulaOk = formulaDelta <= 0.005 && priceInWindow;
      if (!windowOk && !formulaOk) {
        problems.push(`% ${quote.changePercent.toFixed(3)} off venue ${pctAtOurPrice.toFixed(3)} at our price (formula ${formulaDelta.toFixed(3)}pp)`);
      } else if (!windowOk) {
        tickOnly = true;
      }
    }

    rows.push({
      ticker: target.label,
      venue: target.venue,
      ours: {
        price: quote.price,
        previousClose: quote.previousClose ?? null,
        changePercent: quote.changePercent,
        providerId: quote.providerId,
        ageMs,
      },
      venueFacts: after,
      driftPP,
      tickOnly,
      status: problems.length === 0 ? "ok" : "FAIL",
      detail: problems.join(", "),
    });
  } catch (error) {
    rows.push({
      ticker: target.label,
      venue: target.venue,
      ours: { price: NaN, previousClose: null, changePercent: NaN, ageMs: 0 },
      venueFacts: { price: null, previousClose: null, changePercent: null, note: "-" },
      driftPP: 0,
      tickOnly: false,
      status: "FAIL",
      detail: error instanceof Error ? error.message : String(error),
    });
  }
  // A little air between venues keeps a 40-ticker sweep inside everyone's rate limits.
  await new Promise((resolve) => setTimeout(resolve, 100));
}

function pad(value: string, width: number): string {
  return value.length >= width ? value : value + " ".repeat(width - value.length);
}

function money(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return "-";
  return value >= 1000 ? value.toFixed(2) : value.toFixed(value >= 1 ? 2 : 5);
}

function pct(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return "-";
  return `${value > 0 ? "+" : ""}${value.toFixed(3)}%`;
}

if (!quiet) {
  console.log("");
  console.log([
    pad("TICKER", 12), pad("VENUE", 14), pad("OUR PRICE", 13), pad("VENUE PRICE", 13),
    pad("OUR PREV", 13), pad("VENUE PREV", 13), pad("OUR %", 10), pad("VENUE %", 10), "PROVIDER",
  ].join(" "));
  console.log("-".repeat(136));
}
let failures = 0;
for (const row of rows) {
  if (row.status === "FAIL") failures += 1;
  if (quiet && row.status === "ok") continue;
  console.log([
    pad(row.ticker, 12),
    pad(row.venue, 14),
    pad(money(row.ours.price), 13),
    pad(money(row.venueFacts.price), 13),
    pad(money(row.ours.previousClose), 13),
    pad(money(row.venueFacts.previousClose), 13),
    pad(pct(row.ours.changePercent), 10),
    pad(pct(row.venueFacts.changePercent), 10),
    row.ours.providerId ?? "-",
    row.status === "FAIL" ? `  <<< ${row.detail}` : "",
  ].join(" "));
}

const byVenue = new Map<string, { total: number; failed: number }>();
for (const row of rows) {
  const entry = byVenue.get(row.venue) ?? { total: 0, failed: 0 };
  entry.total += 1;
  if (row.status === "FAIL") entry.failed += 1;
  byVenue.set(row.venue, entry);
}

console.log("");
console.log(`tickers checked : ${rows.length}`);
for (const [venue, entry] of byVenue) {
  console.log(`  ${pad(venue, 16)} ${entry.total - entry.failed}/${entry.total} matched`);
}
const drifting = rows.filter((row) => row.driftPP >= 0.05);
console.log(`venue drift     : ${drifting.length} ticker(s) had a venue reference move >=0.05pp across the read window`);
for (const row of drifting) {
  console.log(`  ${pad(row.ticker, 12)} venue's own %% moved ${row.driftPP.toFixed(3)}pp between the two reads; ours matched inside it`);
}
const tickRows = rows.filter((row) => row.tickOnly);
console.log(`tick-only rows  : ${tickRows.length} (same baseline, price moved one tick between reads)`);
for (const row of tickRows) console.log(`  ${row.ticker}`);
console.log(`mismatches      : ${failures}`);
console.log(`tolerance       : price ${PRICE_TOLERANCE_PCT}% · change ${PCT_TOLERANCE} percentage points`);
const providers = new Set(rows.map((row) => row.ours.providerId));
console.log(`providerIds     : ${[...providers].join(", ")}`);
process.exit(failures === 0 ? 0 : 1);
