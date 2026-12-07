# Sheep

A Bloomberg-style terminal in your terminal, with **no Gloom Cloud in the market-data path**.

Every price, percent change, headline and basis number comes from a venue's own public API:

| What | Where it comes from |
|------|---------------------|
| `BTCUSDT`, `ETH`, `SOL`, `XRP`, `DOGE`, `BNB`, `LINK` | Binance Spot REST |
| `PERP:BTC`, `PERP:ETH`, `PERP:SOL`, … | Binance **USD-M Futures** REST (never spot) |
| `HL:BTC`, `HL:ETH`, `HL:SOL`, … | Hyperliquid REST |
| `AAPL`, `MSFT`, `NVDA`, `JPM`, `XOM`, `TSLA`, `BRK-B`, `KO` | Yahoo Finance (1-day baseline + pre/post) |
| `SPY`, `QQQ`, `DIA`, `IWM` | Yahoo Finance |
| `^GSPC`, `^IXIC`, `^DJI`, `^VIX`, `^TNX`, `^RUT` | Yahoo Finance |
| `EURUSD=X` | Yahoo Finance |
| Per-ticker news (`news NVDA`) | Yahoo news search (per symbol), then the ticker's RSS |
| Headlines | Yahoo market/index/crypto news + MarketWatch + Cointelegraph + CoinDesk |

## Layout

```
sheep/
├── fork/      Vendored Gloom (TypeScript) at upstream 1e3265ed + Sheep's patches
├── plugin/    The gloom-independent plugin: market data, news, the BASIS pane
├── docs/      Architecture, data sources, migration, verification log
└── scripts/   verify-venues.ts — the 39-ticker proof against each venue
```

One repository, three folders. There is deliberately no second copy of anything: the plugin is not
duplicated inside the fork, and the fork is not published as its own package.

## Quick start

```bash
# 1. the app
cd fork
bun install

# 2. the data plugin (the app links it from a checkout)
bun bin/gloom plugin link "$(cd ../plugin && pwd)"

# 3. prove the data before you trust it
cd ..
bun scripts/verify-venues.ts
```

Then:

```bash
cd fork
bun bin/gloom quote AAPL          # Apple, from Yahoo, with pre/post market
bun bin/gloom quote PERP:ETH      # Binance USD-M perpetual
bun bin/gloom quote HL:ETH        # Hyperliquid perpetual
bun bin/gloom news NVDA           # per-ticker stories, minutes old
bun bin/gloom news headlines      # the wire
bun bin/gloom basis ETH           # spot vs perp, funding, APR, braille chart
bun bin/gloom provider status     # which source answers, and the lock
bun bin/gloom independent status  # the baseline this profile is on
bun bin/gloom independent match   # move an existing profile onto it
```

The terminal UI (OpenTUI) boots with `bun bin/gloom` and has the same data:

```bash
bun bin/gloom          # then type:  BASIS   or   AAPL <Enter>
```

## The one rule

A profile on the baseline has `marketDataSource: "gloom-independent"` and `disabledSources:
["gloomberb-cloud"]`. While that lock is set, **no other capability may answer with a price or a
headline**, whatever plugin installed it — cloud, a marketplace feed, a broker. That is enforced in
the fork's capability registry, not by convention. A fresh profile gets it automatically, and an
existing profile is moved onto it by `gloom independent match`.

`docs/MIGRATION.md` explains what that command changes and how to opt out.

## Verification

Nothing here is called "working" without a command that shows it. `docs/VERIFICATION.md` is the log of
what was actually run, on what date, with its output — including the checks that could not be run.

The short version:

- `bun scripts/verify-venues.ts` — 40 tickers across 4 venues, our price / previous close / percent
  against the venue's own numbers, bracketed in time so a moving reference cannot be blamed by accident.
- `cd plugin && bun test` — the plugin's own unit tests.
- `cd fork && bun test` — the app suite, with the same failures the pristine upstream has.
