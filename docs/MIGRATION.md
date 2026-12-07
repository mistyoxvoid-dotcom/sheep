# Migrating a profile

Two different profiles, two different problems.

## A fresh profile

Nothing to do. The first save writes:

```jsonc
{
  "marketDataSource": "gloom-independent",
  "disabledSources": ["gloomberb-cloud"]
}
```

because `normalizeConfigForSave` applies the baseline. There is no "setup step" to forget.

## An existing profile

Loading it also applies the baseline (`normalizeLoadedConfig`), so a profile that had cloud on starts
using the independent source the first time the new build runs — and is written back, so the change
survives a downgrade to the old binary.

That covers the config. It cannot cover everything, because two things need a decision only the user
can make:

1. **Other market-data plugins.** A profile with `alpaca-data`, or any marketplace plugin that serves
   prices or news, has a plugin installed that is now pointless and may still be polling. The lock
   stops it from answering, but leaving it enabled spends its network calls for nothing.
2. **A profile that was signed in to Gloom Cloud.** The session and the chat/sync features are not
   market data. Sheep turns the cloud's *sources* off; it does not sign anyone out.

`gloom independent match` is that decision, in one command:

```bash
gloom independent status     # what answers now, what the lock is holding back
gloom independent match      # lock the source, turn the cloud off, disable the strays
gloom independent match --dry-run
```

`match` reports exactly what it wrote:

```
Lock: gloom-independent (set)
Gloom Cloud: off
Disabled 1 other market-data plugin(s): alpaca-data
Wrote /Users/you/.gloomberb
```

It never deletes a plugin, only disables it (`disabledPlugins`), so `gloom plugin enable alpaca-data`
puts it back.

## Opting out

Setting the lock to an empty string is the explicit escape hatch, and it is respected forever after:

```jsonc
{ "marketDataSource": "" }
```

A profile in that state is untouched by the baseline: cloud comes back as a source, marketplace
plugins answer again, and `gloom provider status` shows `Lock: (none)`.

## Restoring Gloom Cloud completely

```bash
gloom config set disabledSources []   # or edit config.json
# and set "marketDataSource": ""
```
