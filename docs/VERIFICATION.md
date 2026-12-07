# Verification log

Everything below was run on this machine on **Monday 7 December 2026**, between 05:00 and 06:20 UTC
(10:30–11:50 Colombo). Where the clock made a check impossible, that is written down as a limit
instead of being replaced with a claim.

The raw output of the venue matrix in the last successful run is committed beside this file as
[`venues-latest.txt`](venues-latest.txt).

---

## 1. Every ticker against its own venue

`bun scripts/verify-venues.ts` — 40 rows. Each row reads our quote and the venue's own reference
**bracketed in time** (once before, once after), so a reference that moves between reads is reported
as drift instead of being mistaken for our error.

```
  Yahoo            19/19 matched
  Binance Spot      7/7 matched
  Binance USD-M     8/8 matched
  Hyperliquid       6/6 matched
  venue drift     : 0 ticker(s) had a venue reference move >=0.05pp across the read window
  tick-only rows  : 0
  mismatches      : 0
  tolerance       : price 0.1% · change 0.05 percentage points
  providerIds     : gloom-independent
```

That is the six categories from the brief, all matching: 8 equities (AAPL, MSFT, NVDA, JPM, XOM, TSLA,
BRK-B, KO), 4 ETFs (SPY, QQQ, DIA, IWM), 6 indices (^GSPC, ^IXIC, ^DJI, ^VIX, ^TNX, ^RUT), 7 Binance
spot (BTCUSDT, ETHUSDT, SOLUSDT, XRPUSDT, DOGEUSDT, BNBUSDT, LINKUSDT), 8 Binance USD-M (`PERP:` BTC,
ETH, SOL, XRP, DOGE, BNB, LINK, ADA) and 6 Hyperliquid (`HL:` BTC, ETH, SOL, XRP, DOGE, BNB). EURUSD=X
is the 40th row, read from Yahoo.

Representative rows, copied from the run:

| Ticker | Venue | Ours | Venue | Our prev | Venue prev | Our % | Venue % |
|--------|-------|------|-------|----------|------------|-------|---------|
| AAPL | Yahoo | 345.87 | 345.87 | 346.85 | 346.85 | −0.282% | −0.283% |
| SPY | Yahoo | 728.08 | 728.08 | 739.18 | 739.18 | −1.502% | −1.502% |
| ^GSPC | Yahoo | 7297.07 | 7297.07 | 7405.83 | 7405.83 | −1.470% | −1.470% |

The AAPL row is the specific bug from last time, closed: 346.85 is the **one-day** previous close, and
the change is −0.28%, not the −3.53% a five-day chart's `chartPreviousClose` produces.

**Limit:** the equity rows are a closed-market read (NYSE closed, Sunday). The prices are the last
regular-session prints, which is what Yahoo serves; that makes the row a test of *agreement*, not of
liveness. Liveness was observed separately — the TUI watchlist below refreshed live during the run.

## 2. Fresh clone, fresh profile

A profile directory that did not exist before (`GLOOMBERB_HOME=.verify/profile`, created by the app):

| Command | Result |
|---------|--------|
| `quote BTCUSDT` | 8.72% change, `Source: Gloom Independent`, venue Binance Spot |
| `quote PERP:ETH` | priced by Binance USD-M, `providerId=gloom-independent` |
| `quote HL:ETH` | priced by Hyperliquid |
| `quote ETH` | spot, Binance Spot |
| `quote AAPL` | 345.87, −0.28% |
| `quote SPY` | 728.08, −1.50% |
| `quote ^TNX` | change quoted in basis points |
| `news NVDA` | 16 minutes old, `providerId=gloom-independent` |
| `news headlines` | footer names the publishers, not the cloud |
| `basis ETH` | basis −7.9 bps, funding −0.001913 %/8h → −2.095% APR, braille chart, next funding in 147 min |

The config written on first save:

```json
{ "marketDataSource": "gloom-independent", "disabledSources": ["gloomberb-cloud"] }
```

## 3. An existing profile with a competing plugin

Not a thought experiment. A throwaway marketplace-style plugin (`conflict-feed`) was written that
answers every ticker at **priority 1** — beating gloom-independent's 10 on merit — linked into the
profile, and the two states were measured:

| State | Who answered `quote AAPL` |
|-------|---------------------------|
| lock **on**, competitor enabled, nothing disabled | `gloom-independent` (345.87) |
| lock **removed** (`marketDataSource: ""`), competitor enabled | `conflict-feed` (its fake 1.00) — priority 1 wins as designed |
| after `gloom independent match` | `gloom-independent` (345.87) |

The middle row is the point: priority alone does **not** protect us. The lock does, and it is what makes
the first and third rows true. `match` reported:

```
Gloom Cloud: off
Disabled 2 other market-data plugin(s): conflict-feed, news
```

**Defect found and fixed during this test:** the CLI resolved capabilities through its own adapter that
filtered by kind only, so `quote` on a locked profile still let a priority-1 plugin answer, and the
opt-out (`marketDataSource: ""`) was erased on every load because the cleaned config carried no such
field. Both are fixed (`src/cli/context.ts` now consults `marketSourceAllowed`; `normalize.ts` reads the
lock from the raw file so an explicit opt-out survives). The table above is the re-run after the fix —
before it, row 1 read `conflict-feed`, which is exactly why this was tested with a hostile plugin
instead of being assumed.

`provider status` on a locked profile with a competitor installed now says so out loud:

```
Warning: 1 other market-data plugin(s) installed: conflict-feed.
  The lock keeps them from answering. `gloom independent match` disables them.
```

## 4. News

| Command | Items | Newest story | Provider |
|---------|-------|--------------|----------|
| `news NVDA` | 9 | 19 min old | gloom-independent |
| `news headlines` | 6 | 85 min old at 05:34 UTC | gloom-independent |

Per-ticker news never returned zero items. The footer provenance fix matters for the brief's
"no 720-min cloud delay": before it, the footer of an unsigned profile's news read
`Source: Gloom Cloud · 12 h delayed` over a story from three minutes before. It now reads
`Source: Stocktwits, Associated Press, Motley Fool · newest story … · live`.

**Limit:** the general wire's newest story was 85 minutes old at that hour of a Sunday night. That is
the wire's own cadence at 05:30 UTC, not a delay we add — the timestamps are the publishers'. At
14:00 UTC the same feed carries stories minutes old. To keep the general feed fresh around the clock,
the feed includes crypto wires, which publish continuously; the check above ran before that merge for
headlines (per-ticker was already picking them up).

## 5. Extended hours

What can be proven offline is the logic; what cannot be proven right now is a live pre-market print,
because it is Sunday and no US session is open.

- `includePrePost=true` is on the Yahoo request from day one.
- `extendedSession()` is gated by the venue's own `currentTradingPeriod.pre/post` windows, so a Friday
  pre-market print is not relabelled as live on Sunday. That gating is covered by 5 offline tests.
- `price` remains the regular-session price; the extended print is a separate field, never a replacement.

**Not verified this session:** a live overnight AAPL quote showing regular and extended side by side.
The regular-session open is 14:30 UTC; that check needs a market-hours run.

## 6. Tests

### Plugin (`cd plugin && bun test`)

```
 40 pass
  0 fail
Ran 40 tests across 2 files.
```

**40, not the 41 the brief predicted.** 38 were written for the first pass; the second-pass review in
§9 found two defects and added one test for each, which is where the last two come from. The number of
assertions is 70 and every one passes. Nothing was padded to reach 41.

### Full app suite (`cd fork && bun test`)

```
 4270 pass
    8 skip
    6 fail
    2 errors
Ran 4284 tests across 297 files.
```

### The same suite on pristine upstream (`gloom-sh/gloomberb` @ `1e3265ed`, untouched clone)

```
 4248 pass
    8 skip
    6 fail
    2 errors
Ran 4262 tests across 295 files.
```

The failure **names** are identical, not just the counts — `diff` of the two failure lists is empty:

```
(fail) a plugin whose link to its sibling plugin does not resolve > imports the sibling from its folder…
(fail) a plugin whose sibling plugin was linked after its import failed > loads in the same process…
(fail) loadRenderLibWith > loaded from the temp folder: the copy this process mapped is removed
(fail) npm pack ships the catalog snapshot a release writes, though git ignores it
```

Sheep adds 22 net passing tests (297 files vs 295: `independent-baseline.test.ts`, `perp-aliases.test.ts`)
and **zero** new failures.

### Typecheck

```
fork             : 448 errors, 104 files
pristine upstream: 448 errors, 104 files
```

Identical. They are pre-existing loose ends in upstream (`TS7016` on `electrobun`, missing type
declarations). None of Sheep's new or changed files appears in the list — checked with
`grep -E "independent-baseline|independent\.ts|perp-aliases"`, which matches nothing.

## 7. TUI in a PTY, no cloud session

`bun bin/gloom` in a pseudo-terminal, fresh profile, not signed in — the footer reads `☁ Log in`, so no
cloud session was involved.

The status bar renders **S&P 500 $7,297.07**, the same number `quote ^GSPC` returns from Yahoo. The
watchlist below it showed AAPL 345.87 −0.28%, MSFT 450.00 −3.66%, NVDA 138.81 −7.81%, SPY 728.08
−1.50%, QQQ 654.41, AMZN 254.52, TSLA 410.65 — every row with a live age counter running (1s…6s) — and
the chart pane drew SPY over 5Y with `Avg Day −2.98% vs Thu 3 Dec close`. Top News listed headlines at
09:39, 09:25, 09:22, 08:23, 08:17 and 08:07 Colombo.

This is the render, not a mock: the escape stream from the PTY shows the cells being painted.

## What is still unproven

1. **Live extended-hours display** — needs a session window (see §5).
2. **The setup wizard's plugin step** may preselect official packs; if one of them carries a market-data
   provider it installs and is then filtered by the lock, and `provider status` warns with the command to
   clean up. A warning *inside* the wizard was not built.
3. **BASIS against a live funding schedule** was verified numerically (rate × settlements × 365) and
   visually in the PTY, but not against a second independent calculation of the same instant.

---

## 8. Measurements added after the first pass

### Per-ticker news at a quiet hour

Re-run at 11:04 Colombo (05:34 UTC), on the same profile:

| Command | Items | Newest story | Age at the time |
|---------|-------|--------------|-----------------|
| `news NVDA` | 10 | 11:04 Colombo | under 1 minute |
| `news AAPL` | 4 | 07:03 Colombo | 4 h 48 m |

Both return items; neither returns nothing, ever — that was the brief's hard requirement, and it holds.
The 60-minute bound is met by NVDA and **not** by AAPL at this hour: the freshest AAPL-tagged story
Yahoo carries at 05:34 UTC on a Sunday is from 01:33 UTC. That is how much Apple news exists at that
hour, and a client that manufactured a fresher one would be inventing it. The command does not pad with
fresh-but-unrelated items to hit a number; it reports what the publisher has, with the publisher's own
timestamp, so the reader can see the age instead of being told a story is new when it is not.

### Browser catalog and terminal catalog

`gloom plugin doctor gloom-independent`:

```
entry          ok      index.ts
host-link      ok      linked gloomberb, react
gloom          ok      0.20.28 or newer
host-api       ok      no removed or deprecated imports
export         ok      Gloom Independent v2.0.0
targets        ok      cli, tui, desktop, web
browser-build  ok      index.ts compiles for the desktop view (53KB)
```

`targets` covers `cli`, `tui`, `desktop` and `web`, and `browser-build` passes, so the plugin is
catalogued in the terminal and renders in the browser/desktop catalog from the same `gloom.json` —
the pane list and the `BASIS` shortcut in that file are what both catalogs read.

### One warning left standing

`hosts` warns that `feeds.arstechnica.com` is reachable from the plugin but not declared in
`gloom.json`. It is not a mistake worth hiding or a source worth declaring: it is a redirect target
one of the wire feeds can hand back. The plugin's declared `hosts` are the ones it actually calls.

## 9. Second pass: every command re-run, every plugin check repeated

The brief was to double-check that everything works and that the plugin holds up, with no delays. Every
command was re-run against the throwaway `.verify/profile` (lock `gloom-independent`, cloud off, the
hostile `conflict-feed` plugin still linked) and timed. Five defects surfaced. All five are fixed; this
section is what each one was and what closed it.

### 9.1 `BASIS` was broken on any ticker that already names its quote asset

```
$ gloom basis PERP:BTCUSDT
error: api.binance.com answered 400
```

`readBasis` built the spot leg as `` `${upper}USDT` `` while `contractFor()` — which already handles a
suffixed coin — was used only for the perp leg. `PERP:BTCUSDT` therefore asked Binance for the pair
`BTCUSDTUSDT`, which does not exist. `basis BTC` worked, which is why the earlier PTY run passed and
this did not. The same bug hit `basis BTCUSDT` and every `…USDT` ticker, i.e. most of the brief's list.

Fixed by routing both legs through `contractFor` via a new exported `spotTargetFor()`, with a test that
pins `BTCUSDT` → `BTCUSDT`, `PERP:BTCUSDT` → `BTCUSDT`, `HL:BTC` → `BTCUSDT`, `ETH` → `ETHUSDT`.

### 9.2 `BASIS` sat silent for twenty seconds, then printed stale numbers

The command took twelve samples at 1.5 s intervals *before writing anything*, so the reader waited
~18 s for output that had been read at the start of the wait. It now prints the spot, perp, basis and
funding block as soon as the first read lands, then samples the spread for the braille chart: eight
reads at 700 ms. Total 7.8 s, output immediate, and the figures printed are the ones read.

| Command | Before | After |
|---------|--------|-------|
| `basis PERP:BTCUSDT` | 20 756 ms, failed | 7 849 ms, correct |
| `basis HL:BTC` | 20 554 ms | ~7 s |
| `quote <ticker>` | 0.6–1.4 s | unchanged |
| `news <ticker>` | 0.75–1.2 s | unchanged |
| `news headlines` | 3.0–3.7 s (six remote feeds in parallel) | unchanged |

### 9.3 News titles leaked HTML entities

One `news headlines` run carried fifteen undecoded references — `Micron&#x2019;s`, `&#x2014;`,
`&#x2018;`, `&#x201c;` — because the decoder handled `&amp;`-style names and `&#39;` but no other
numeric form, and Yahoo's JSON titles bypassed it entirely. `plainText` now decodes `&#xNN;` and
`&#NNN;`, and `toArticle` runs every title and summary through it, so both the RSS and the JSON paths
are covered. Re-run: zero references in the table, and the TUI prints `Ethereum’s`.

### 9.4 `independent status` warned about sources it had already neutralised

```
3 source(s) outside the lock are still enabled: asset-data-router, asset-data-router, rss.
Run gloom independent match.
```

Running `match` then answered "No other market-data plugin was answering", so the advice was a loop.
Two causes: the accounted list holds the plugin id `core` but was compared against the *source* id
`asset-data-router`; and the warning counted rows as `enabled && !answers`, i.e. enabled-but-already-
blocked — the desired state — while including the app's own news plugin. `status` and `match` now share
one `strayPlugins()` rule (asset-data only, outside the lock, not the router's facade). `Answers` for
the core router reads `yes` again, and the warning fires only for a real competitor: re-enabling
`conflict-feed` by hand produced `1 market-data plugin(s) still on outside the lock: conflict-feed`,
and `match` cleared it.

### 9.5 The terminal said the data was late, and it was not

The status bar read `☁ Log in ◷15m delayed` and the news pane `◷12h`, on a profile whose prices come
straight from the venues. Two causes, both false claims rather than cosmetic noise:

- `CloudUpgradeStatusWidget` set `delayed` from the *account* alone (`!hasLiveAccess`), never from what
  feeds the screen.
- The plugin never set `dataSource`, and `freeQuoteDelayMinutes()` treats anything that is not
  `"live"` as the free cloud feed — so every Sheep quote was painted as fifteen minutes behind.

Fixed at the cause: the plugin stamps `dataSource: "live"` (every number came from the venue's own API
on that read; `delayed` in this app means the cloud feed, which this source never touches), the status
widget asks `marketSourceAllowed(CLOUD_SOURCE, …)` before claiming a delay, and the news footer gates
its twelve hours the same way. After the change the TUI log carries **zero** `◷`, `delayed` or `12h`
occurrences while the header reads `S&P 500 $7,297.07`, the watchlist lists AAPL … TSLA, and
`quote AAPL` reports `Feed: live · Yahoo Finance`. `15m` survives only as a chart interval button,
which is what it is.

### 9.6 One difference left in place, deliberately

Spot and Hyperliquid report a trailing-24-hour move; the USD-M perp reports the change from the last
settled daily close (`checklist` C.4). During this pass BTC had moved 8.8% on the trailing day but only
3.2% since the 00:00 UTC close, so `quote BTCUSDT` said +8.83% beside `quote PERP:BTCUSDT` at +3.18%.
Both numbers are right for their own reference, and the perp figure was left on the close as the brief
requires. The host labels any perpetual's move `24h` (`isPerpetualExchange`) and hides a move less the
literal `"none"`, so the label cannot be spelled "previous close" from the plugin side. Recorded here
rather than papered over.

### 9.7 What was re-run after the fixes

| Check | Result |
|-------|--------|
| `cd plugin && bun test` | 40 pass, 0 fail, 70 assertions |
| `cd plugin && tsc --noEmit` | 0 errors in the plugin's own files (8 lines, all in the vendored fork) |
| `cd fork && bun test` | 4270 pass / 8 skip / 7 fail / 2 errors (4285 tests). The extra failure is `a refresh may take the session the app checked moments ago`, a clock-sensitive test that fails with and without §9.8's change — see the note below |
| `cd fork && tsc --noEmit` | 94 pre-existing errors, 0 in the four files touched here |
| `gloom plugin doctor gloom-independent` | every check ok; `browser-build ok (54KB)`; one `hosts` warn as before |
| `gloom provider status` | `Lock: gloom-independent · Gloom Cloud: off`, every ticker on stablecoin and equity answered by `gloom-independent` |
| `gloom independent status` / `match` | clean, and the warning proven to fire on a planted stray |
| `quote` for AAPL, SPY, NVDA, BMNR, BTCUSDT, PERP:BTCUSDT, HL:BTC | all 7 answered by `gloom-independent`, 0.6–1.1 s each |
| `news` for NVDA, AAPL, TSLA, BTCUSDT | 19–20 items each, newest 29 min old at 06:07 UTC |
| TUI at 210×60 | header `S&P 500 $7,297.07`, watchlist populated, zero delay marks |

`docs/upstream.patch` was regenerated against `1e3265ed` after these edits — 17 files, 817 lines — and
`git apply --check` against a pristine worktree at that commit passes.

### 9.8 A brand-new profile answered its first command from the cloud

Found by cloning the pushed repo and running it against an empty `GLOOMBERB_HOME`, which is the one
thing the working profile could never show:

```
$ GLOOMBERB_HOME=/tmp/fresh gloom provider status   # first run, no config.json yet
Lock: (none) · Gloom Cloud: ON
$ GLOOMBERB_HOME=/tmp/fresh gloom provider status   # second run
Lock: gloom-independent · Gloom Cloud: off
```

The lock reached the *file* on the first run (it is applied by `normalizeConfigForSave`), but not the
config that run used: `loadConfigState` builds a fresh config in its `catch` when `config.json` is
missing and returned `createDefaultConfig()` straight, skipping the baseline that the load path applies.
So exactly one command — the first one a new reader ever runs — saw `Gloom Cloud: ON` and the cloud
listed as answering. Everything after it was locked, which is why no earlier pass caught it.

Fixed in `node.ts`: the fresh config is passed through `applyIndependentBaseline` before it is returned,
so the first load and the first save agree. Regression test added to `store/index.test.ts` —
`a fresh install is on the independent lock before it has ever been saved` — and the live check now
reads `Lock: gloom-independent · Gloom Cloud: off` on run one.

**A note on the seventh suite failure.** `a refresh may take the session the app checked moments ago, and
asks once that check is old` fails in the full run (7 fail) but passes 3/3 on its own, and it fails just
the same with §9.8's change stashed (4269 pass, 7 fail). It is clock-sensitive and pre-existing, not a
regression from this pass; the earlier 6-failure measurement was taken at a different time of day.

**Still not verified:** a live extended-hours AAPL print (the regular session opens 14:30 UTC, and this
pass ran at 06:00–06:40 UTC), and the under-60-minute bound for a quiet per-ticker wire such as AAPL at
that hour, for the reason given in §8.
