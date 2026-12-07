/**
 * Terminal spellings for perpetual markets.
 *
 * The host spells a perpetual as the venue's own listing (`ETHUSDT:BINANCE`, `ETH:HYPERLIQUID`), and the
 * listing resolver rejects anything it cannot find a listing for. `PERP:ETH` and `HL:ETH` are the
 * spellings this tree's readers type, so they are expanded to the host's own listing before parsing
 * looks at the argument at all: by then there is nothing left to validate against a listing it does not know.
 */

/** Binance USD-M quote suffixes: a coin already spelled as a contract is left alone. */
const CONTRACT_SUFFIX = /(USDT|USDC|BUSD|FDUSD|TUSD)$/;

const QUOTE_CURRENCY = /^(USDT|USDC|BUSD|FDUSD|TUSD)$/;

/**
 * The host listing `raw` names through a perp alias, or null when it names none.
 *
 * - `PERP:ETH` -> `ETHUSDT:BINANCE` (Binance USD-M futures)
 * - `PERP:ETHUSDT` -> `ETHUSDT:BINANCE`
 * - `HL:ETH` -> `ETH:HYPERLIQUID`
 * - `HL:xyz:BRENTOIL` -> `xyz-BRENTOIL:HYPERLIQUID` (a builder dex market)
 */
export function expandPerpAlias(raw: string): string | null {
  const trimmed = raw.trim().replace(/^\$/, "");
  const match = /^(PERP|HL|HYPERLIQUID):(.+)$/i.exec(trimmed);
  if (!match) return null;
  const kind = match[1]!.toUpperCase();
  const rest = match[2]!.trim();
  if (!rest) return null;
  if (kind === "PERP") {
    const coin = rest.replace(/[\s/]/g, "").toUpperCase();
    if (!coin) return null;
    // A spot pair named outright (`PERP:BTC-USD`) is not a contract; the venue's contracts carry no dash.
    if (coin.includes("-")) return null;
    const contract = CONTRACT_SUFFIX.test(coin) || QUOTE_CURRENCY.test(coin) ? coin : `${coin}USDT`;
    return `${contract}:BINANCE`;
  }
  // Hyperliquid: `ETH` is its default dex, `xyz:BRENTOIL` a builder dex market.
  const parts = rest.split(":");
  if (parts.length === 2) {
    const [dex, coin] = parts as [string, string];
    if (!dex || !coin) return null;
    return `${dex.toLowerCase()}-${coin.toUpperCase()}:HYPERLIQUID`;
  }
  const coin = rest.toUpperCase();
  return coin ? `${coin}:HYPERLIQUID` : null;
}
