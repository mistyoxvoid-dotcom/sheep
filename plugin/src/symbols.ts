/**
 * Which venue answers for a ticker.
 *
 * The host hands a provider a listing as (`ticker`, `exchange`). This module is the single place that
 * decides what that listing means:
 *
 *  - `HYPERLIQUID`               -> that venue's perpetual
 *  - `BINANCE` + a contract      -> Binance USD-M futures (`ETHUSDT`), never spot
 *  - `BINANCE` + a dash pair     -> Binance spot (`BTC-USD` is BTCUSDT there)
 *  - a US exchange code          -> Yahoo Finance
 *  - no exchange                 -> spot for a crypto name, Yahoo for anything else
 *
 * The listing's own exchange is kept (`exchange`) and the venue that priced it is kept separately
 * (`venue`): collapsing the two is what made `PERP:ETH` read as if ETH were the exchange.
 */

export type VenueId = "binance-spot" | "binance-futures" | "hyperliquid" | "yahoo";

export interface Target {
  venue: VenueId;
  /** The venue's own symbol: `BTCUSDT`, `BTC`, `AAPL`, `^GSPC`. */
  symbol: string;
  /** The listing's exchange code as asked (`HYPERLIQUID`, `BINANCE`, `NASDAQ`, or empty). */
  exchange: string;
  /** The ticker as the host asked for it, echoed back on the quote. */
  requested: string;
}

/** Venue display names, the value a quote's `priceVenue` carries. */
export const VENUE_NAMES: Readonly<Record<VenueId, string>> = {
  "binance-spot": "Binance Spot",
  "binance-futures": "Binance USD-M",
  hyperliquid: "Hyperliquid",
  yahoo: "Yahoo Finance",
};

/** Binance USD-M quote assets: a contract already spelled this way is left alone. */
const CONTRACT_SUFFIX = /(USDT|USDC|BUSD|FDUSD|TUSD)$/;

/** A spot pair named with a dash: `BTC-USD`. */
const DASH_PAIR = /^([A-Z0-9]{2,10})-([A-Z]{2,5})$/;

/** Coins this source reads as Binance spot when they arrive without an exchange. */
const CRYPTO_NAMES: ReadonlySet<string> = new Set([
  "BTC", "ETH", "SOL", "XRP", "DOGE", "BNB", "LINK", "ADA", "AVAX", "TON", "SUI",
  "LTC", "BCH", "DOT", "TRX", "PEPE", "SHIB", "NEAR", "APT", "ARB", "OP", "MATIC",
]);

/** Perpetual venue codes, which the host treats as contract venues (not spot listings). */
const PERP_EXCHANGES: ReadonlySet<string> = new Set(["BINANCE", "HYPERLIQUID", "BYBIT", "OKX", "DERIBIT", "DYDX"]);

/** Codes that mean "a US listing", which Yahoo answers. */
const US_EXCHANGES: ReadonlySet<string> = new Set([
  "NYSE", "NASDAQ", "NYSEARCA", "AMEX", "BATS", "ARCA", "USA", "US", "OTC", "PINK", "CBOE", "INDEX", "INDX",
]);

/**
 * Exchanges Yahoo spells by suffixing the ticker (`0700.HK`, `VOD.L`, `7203.T`).
 *
 * Without these a Codex listing went to Yahoo unsuffixed, so `0700:HKEX` asked for `0700` and came back
 * "no quote provider available" for every Hong Kong, London, Tokyo, German and Canadian share.
 */
const YAHOO_EXCHANGE_SUFFIX: Readonly<Record<string, string>> = {
  HKEX: ".HK", LSE: ".L", JPX: ".T", TSE: ".T", XETRA: ".DE", TSX: ".TO", TSXV: ".V",
  EPA: ".PA", AMS: ".AS", BRU: ".BR", LIS: ".LS", SWX: ".SW", BIT: ".MI", VIE: ".VI",
};

/**
 * Codes that may follow a colon in a ticker (`ETHUSDT:BINANCE`, `AAPL:NASDAQ`).
 *
 * A colon also separates a Hyperliquid builder dex (`xyz:BRENTOIL`), which is NOT an exchange, so a
 * ticker is only split when what follows the colon is one of these: otherwise "xyz:BRENTOIL" would
 * become the symbol "XYZ" on an exchange called BRENTOIL.
 */
const INLINE_EXCHANGE_CODES: ReadonlySet<string> = new Set([
  ...PERP_EXCHANGES, ...US_EXCHANGES, "BINANCE-FUTURES", "LSE", "TSX", "TSXV", "HKEX", "JPX", "TSE", "XETRA", "EURONEXT",
  "EPA", "AMS", "BRU", "LIS", "SWX", "BIT", "VIE",
]);

/** `ETHUSDT:BINANCE` as its symbol and its exchange, when the tail really is an exchange code. */
function splitInlineExchange(ticker: string): { symbol: string; exchange: string } | null {
  const match = /^(.+):([A-Z][A-Z0-9-]{1,15})$/.exec(ticker);
  if (!match) return null;
  const tail = match[2]!;
  if (!INLINE_EXCHANGE_CODES.has(tail)) return null;
  return { symbol: match[1]!, exchange: tail };
}

function contractOf(coin: string): string {
  const cleaned = coin.replace(/[\s/]/g, "").toUpperCase();
  return CONTRACT_SUFFIX.test(cleaned) ? cleaned : `${cleaned}USDT`;
}

/** Hyperliquid writes a builder dex market as `dex:COIN` and a thousand-unit coin as `kPEPE`. */
function hyperliquidCoin(symbol: string): string {
  const dash = symbol.indexOf("-");
  if (dash > 0) return `${symbol.slice(0, dash).toLowerCase()}:${symbol.slice(dash + 1)}`;
  if (/^K[A-Z0-9]+$/.test(symbol) && symbol.length > 1) return `k${symbol.slice(1)}`;
  return symbol;
}

/**
 * Yahoo spells share classes with a dash (`BRK.B` is `BRK-B`), but a venue it suffixes with a letter
 * (`7203.T`, `VOD.L`) already ends in one, and turning that into a dash asked for a share called `7203-T`.
 */
function yahooSymbol(symbol: string): string {
  if (Object.values(YAHOO_EXCHANGE_SUFFIX).some((suffix) => symbol.toUpperCase().endsWith(suffix))) return symbol;
  return symbol.replace(/\.([A-Z])$/, "-$1");
}

export function targetOf(ticker: string, exchange?: string | null): Target | null {
  const requested = ticker.trim().toUpperCase();
  if (!requested) return null;
  let code = (exchange ?? "").trim().toUpperCase();
  // The host hands a single-listing quote the whole key (`ETHUSDT:BINANCE`) with its exchange beside it.
  let name = requested;
  const inline = splitInlineExchange(requested);
  if (inline && (!code || code === inline.exchange)) {
    name = inline.symbol;
    code = inline.exchange;
  }

  if (code === "HYPERLIQUID") {
    return { venue: "hyperliquid", symbol: hyperliquidCoin(name), exchange: code, requested };
  }
  if (code === "BINANCE" || code === "BINANCE-FUTURES" || code === "BINANCEFUTURES") {
    const pair = DASH_PAIR.exec(name);
    if (pair) return { venue: "binance-spot", symbol: `${pair[1]}${pair[2]}`, exchange: code, requested };
    return { venue: "binance-futures", symbol: contractOf(name), exchange: code, requested };
  }
  if (PERP_EXCHANGES.has(code)) {
    // A venue this plugin does not price; refusing is better than answering with another venue's price.
    return null;
  }
  if (US_EXCHANGES.has(code)) {
    return { venue: "yahoo", symbol: yahooSymbol(name), exchange: code, requested };
  }
  const suffix = YAHOO_EXCHANGE_SUFFIX[code];
  if (suffix) {
    // A ticker that already names the venue (`0700.HK`) is left as it is.
    const symbol = name.includes(".") ? name : `${yahooSymbol(name)}${suffix}`;
    return { venue: "yahoo", symbol, exchange: code, requested };
  }

  const pair = DASH_PAIR.exec(name);
  if (pair) return { venue: "binance-spot", symbol: `${pair[1]}${pair[2]}`, exchange: code, requested };
  if (CONTRACT_SUFFIX.test(name)) {
    return { venue: "binance-spot", symbol: name, exchange: code, requested };
  }
  if (CRYPTO_NAMES.has(name)) {
    return { venue: "binance-spot", symbol: `${name}USDT`, exchange: code, requested };
  }
  if (name.includes("=") || name.startsWith("^")) {
    return { venue: "yahoo", symbol: name, exchange: code, requested };
  }
  return { venue: "yahoo", symbol: yahooSymbol(name), exchange: code, requested };
}

/** The base coin of a spot or contract symbol (`BTCUSDT` -> `BTC`). */
export function baseOf(symbol: string): string {
  return symbol.replace(CONTRACT_SUFFIX, "").replace(/-.*$/, "");
}

/** True for a symbol this module prices as crypto rather than as a listed security. */
export function isCryptoTarget(target: Target): boolean {
  if (target.venue === "hyperliquid" || target.venue === "yahoo") return false;
  return true;
}
