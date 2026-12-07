# Architecture

## Why a fork and a plugin, and not one or the other

Market data in Gloom is a **capability**: a plugin registers an `asset-data` capability with a priority,
and the app's `AssetDataRouter` asks the enabled capabilities in priority order. Almost everything a
data source needs — quotes, history, search, FX, the pane runtime, the CLI — is reachable from a plugin.

What a plugin cannot do is decide **who is allowed to answer**, set a profile's default, migrate an
existing config, or let `PERP:ETH` through the listing parser. Those four things are the difference
between "I installed a data plugin" and "this terminal cannot reach Gloom Cloud", so they live in the
fork. Everything else lives in the plugin, where it can be developed and tested on its own.

```
                 ┌──────────────────────── fork/ (the app) ────────────────────────┐
  gloom quote ──▶│ listing-arg/parse.ts ──(PERP:ETH → ETHUSDT:BINANCE)──▶ resolver  │
                 │                                                        │        │
                 │   plugins/registry ── isCapabilityEnabled + THE LOCK ──┼──┐     │
                 │                                                        ▼  │     │
                 │                            sources/provider-router ◀────┘     │
                 └────────────────────────────┬───────────────────────────────────┘
                                              │ capability: asset-data / news
                                              ▼
                 ┌────────────────────── plugin/ (gloom-independent) ──────────────┐
                 │  provider.ts    Router: ticker + exchange → venue               │
                 │  venues/        binance-spot · binance-futures · hyperliquid    │
                 │                 · yahoo                                        │
                 │  news.ts        per-ticker search → ticker RSS → the wire       │
                 │  panes/basis    spot vs perp, funding, APR, braille chart       │
                 └─────────────────────────────────────────────────────────────────┘
```

## Routing: priority, then the lock

Capabilities sort **ascending** by `priority` (default 1000), so a smaller number answers first:

| Source | Priority | Set where |
|--------|----------|-----------|
| `gl..oom-independent` | 10 | `plugin/src/provider.ts` (`PROVIDER_PRIORITY`) |
| `gloomberb-cloud` | 100 | `fork/src/sources/gloomberb-cloud/index.ts` — patched from 10 on news, 100 already on quotes |
| any marketplace data plugin | 1000 by default | nothing to do; it loses |

Priority alone is a convention a later install can break, so the profile also carries a lock:

```jsonc
// config.json
"marketDataSource": "gloom-independent",
"disabledSources": ["gloomberb-cloud"]
```

`fork/src/config/independent-baseline.ts` owns both. `marketSourceAllowed()` is called from
`PluginRegistry.isCapabilityEnabled`, which means a capability of kind `asset-data` or `news` from any
other source id is **filtered out of routing entirely** — not outranked, filtered. The router's own
aggregate facade is exempt (it is the reader, not a source), and other capability kinds are untouched.

`marketDataSource: ""` is the explicit opt-out and nothing touches such a profile again.

### Fresh profiles and existing ones

`normalizeLoadedConfig` and `normalizeConfigForSave` both run the baseline
(`fork/src/data/config/store/normalize.ts`). That one hook covers three cases at once:

- a profile created now (fresh install) is written with the lock from the first save;
- a profile from before Sheep loads, is migrated in memory, and `needsSave` is set so it is written back;
- a profile already on the baseline is returned byte-identical with `changed: false`.

So "fresh install is not enough" is handled structurally: there is no code path that loads a config
without the baseline being applied.

`gloom independent match` is the manual reconciliation, for the parts a load cannot decide: it also
**disables other plugins** that answer with prices or news, which is a deliberate act on the user's
plugin list rather than a silent default.

## Ticker routing

`plugin/src/symbols.ts` is the only place that decides what a `(ticker, exchange)` pair means:

| Input | Meaning |
|-------|---------|
| `ETHUSDT` + `BINANCE` | Binance **USD-M futures** (`fapi`), never spot |
| `BTC-USD` + `BINANCE` | Binance **spot** (`BTCUSD`) |
| `ETH` + `HYPERLIQUID` | Hyperliquid perpetual |
| `XYZ-BRENTOIL` + `HYPERLIQUID` | that venue's builder dex market (`xyz:BRENTOIL`) |
| `AAPL` + `NASDAQ` | Yahoo Finance |
| `ETH` + *(none)* | spot `ETHUSDT` |
| `SPY`, `^TNX`, `EURUSD=X` + *(none)* | Yahoo Finance |
| `ETHUSDT:BINANCE` + `BINANCE` | the same as the first row: the host passes the whole key |

The last row is not hypothetical — a single-listing quote arrives with the key in `ticker` *and* the
exchange beside it, which is what made `PERP:ETH` read as "no provider" until `splitInlineExchange`
existed. A colon is only split when the tail is a known exchange code, so a Hyperliquid dex
(`xyz:BRENTOIL`) is not mistaken for one.

### Venue echo

Two different facts are kept apart on every quote, and collapsing them is what breaks perp display:

- `symbol` — the listing as asked (`ETHUSDT:BINANCE`);
- `exchangeName` / `listingExchangeName` — the listing's own exchange (`BINANCE`);
- `priceVenue` — the venue that priced it (`Binance USD-M`).

`quote` prints the third as `Feed`, which is why a reader can tell a Binance USD-M perp from a
Hyperliquid one and from Binance spot.

## Change baselines, and the one that was wrong before

| Venue | Baseline | Why |
|-------|----------|-----|
| Binance Spot | `ticker24hr.prevClosePrice` (+ the venue's own `priceChangePercent`) | the venue publishes both; nothing is recomputed, so they match digit for digit. This field is a rolling 24 h reference and it moves between reads — that is its meaning. |
| Binance USD-M | last settled **daily kline close** | the contract ticker carries no previous close, so the venue's own klines supply it |
| Hyperliquid | `prevDayPx` | the venue's own 24 h reference |
| Yahoo | **one-day** chart `chartPreviousClose`, dated from the daily bars | a five-day chart puts the close from a *week* ago in that field (AAPL 358.54 instead of 346.85), which turns a −0.28% day into −3.53% |

A perp is priced `lastPrice → markPrice → indexPrice` in that order: a contract showing `$0` because
only the index printed was a real bug once, and the fallback chain is what stops it.

`changeBasis` is `"24h"` only where the baseline really is rolling. For equities the field is left
unset: the host reads a literal `"none"` as "no valid reference" and hides the move, so sending it
made every stock look unchanged.

## Extended hours

`yahoo.ts` always requests `includePrePost=true`. The one-day chart carries the pre/post prints, and
`extendedSession()` reports one **only while that session's window contains the clock**, from the
venue's own `currentTradingPeriod.pre/post`. Outside a session window it reports nothing, so a
Friday pre-market print is never shown on Sunday wearing a live label. `price` stays the regular-session
price; the extended print is an extra field beside it.

## News

`plugin/src/news.ts` answers per ticker first (`news NVDA`), because a market-wide wire cannot answer
"stories about NVDA". The order is:

1. Yahoo's news search scoped to the symbol — per-symbol by construction, and fresh (minutes);
2. the ticker's own Yahoo RSS feed;
3. the general wire, tagged with the ticker, so the pane is never empty.

General headlines merge Yahoo's market, S&P 500 and crypto streams (crypto publishes around the clock,
which keeps the newest story inside the hour at 05:00 UTC) with MarketWatch, Cointelegraph and
CoinDesk. CoinDesk rate-limits anonymous readers — it is a source, never the only one.

The `access` field each answer returns is `realtime`, and the fork's news footer now reads it that way:
an unsigned profile cannot be reading cloud news, so it names the publishers who carried the stories
instead of printing `Source: Gloom Cloud · 12 h delayed` over a headline from three minutes ago
(`fork/src/cli/commands/market/news.ts`, `newsFreshness`).

## BASIS

`plugin/src/basis.ts` and `plugin/src/funding.ts` compute, from a spot and a perp read taken together:

- `basis = perp − spot`, and in basis points (`basisPercent × 100`);
- funding at the venue's own interval (8 h on Binance USD-M, 1 h on Hyperliquid), plus a **daily** and
  an **annualized** figure: `rate × settlementsPerDay × 365`. Without that normalization an hourly
  venue looks eight times richer than an eight-hourly one at the same rate.

`plugin/src/braille.ts` draws the spread: 2×4 dots per cell, 8 samples per character. Braille is not
decoration here — a 6-row chart is 24 rows of resolution, which is why the spread is readable at
terminal sizes.

## The fork's patch list

Everything Sheep changes in upstream, exhaustively:

| File | Change |
|------|--------|
| `src/config/independent-baseline.ts` | **new** — the lock, its application, `marketSourceAllowed` |
| `src/data/config/store/normalize.ts` | applies the baseline on load and on save |
| `src/types/config.ts` | `marketDataSource?: string` on `AppConfig` |
| `src/plugins/registry/index.ts` | `isCapabilityEnabled` enforces the lock |
| `src/sources/gloomberb-cloud/index.ts` | news priority 10 → 100 |
| `src/cli/listing-arg/perp-aliases.ts` | **new** — `PERP:` / `HL:` expansion |
| `src/cli/listing-arg/parse.ts` | one line: expand the alias before anything validates the listing |
| `src/cli/commands/independent.ts` | **new** — `gloom independent status\|match` |
| `src/cli/commands/system.ts` | registers it; `provider status` shows `Lock`, `Enabled` and `Answers` |
| `src/cli/commands/market/news.ts` | `newsFreshness`: name the publishers, not the cloud, when unsigned |
| tests | `independent-baseline.test.ts`, `perp-aliases.test.ts` |

Nothing else is touched; the rest of the vendored tree is upstream at the pinned commit, which is what
makes a re-base onto a newer upstream a small diff.
