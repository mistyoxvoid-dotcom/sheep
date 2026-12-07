import { saveConfig } from "../../data/config/store";
import {
  applyIndependentBaseline,
  CLOUD_SOURCE,
  INDEPENDENT_SOURCE,
} from "../../config/independent-baseline";
import type { CliCommandDef } from "../../types/plugin";
import { withCliServices } from "../context";
import { CLI_COMMAND_GROUPS } from "../help";

/** Kinds that answer with a price or a headline: whichever of these is live is the market data. */
const LOCKED_KINDS: readonly string[] = ["asset-data", "news"];

/**
 * Sources the lock itself accounts for, so they are never reported as conflicts: the independent source,
 * the cloud (turned off by the baseline), and `core` — the router's own aggregate facade, which is the
 * reader of every source rather than a competing one.
 */
const ACCOUNTED_SOURCES: readonly string[] = [INDEPENDENT_SOURCE, CLOUD_SOURCE, "core"];

interface SourceRow {
  source: string;
  kind: string;
  plugin: string;
  enabled: boolean;
  answers: boolean;
}

/**
 * Every market data and news source the profile knows about, with whether the lock lets it answer.
 * `answers` is false for the cloud by construction: it is a disabled source in a profile on the baseline.
 */
function sourceRows(
  capabilities: {
    manifests(options?: { includeDisabled?: boolean }): Array<{ id: string; kind: string; sourceId?: string }>;
    get(id: string): { pluginId: string } | undefined;
  },
  config: { marketDataSource?: string; disabledSources?: string[]; disabledPlugins?: string[] },
): SourceRow[] {
  const disabledSources = new Set(config.disabledSources ?? []);
  const disabledPlugins = new Set(config.disabledPlugins ?? []);
  const lock = config.marketDataSource;
  return capabilities.manifests({ includeDisabled: true })
    .filter((manifest) => LOCKED_KINDS.includes(manifest.kind))
    .map((manifest) => {
      const source = manifest.sourceId ?? manifest.id;
      const plugin = capabilities.get(manifest.id)?.pluginId ?? "?";
      const enabled = !disabledSources.has(source) && !disabledPlugins.has(plugin);
      const locked = !lock || source === lock || ACCOUNTED_SOURCES.includes(source) || ACCOUNTED_SOURCES.includes(plugin);
      return { source, kind: manifest.kind, plugin, enabled, answers: enabled && locked };
    })
    .sort((left, right) => left.source.localeCompare(right.source) || left.kind.localeCompare(right.kind));
}

/**
 * Competing price feeds that are still on: an asset-data source outside the lock, other than the router's
 * own core facade. News is excluded because the app's wire is not a market-data source, and a source the
 * lock already holds off is reported by the lock itself — calling those strays would send a reader to a
 * command with nothing to do.
 */
function strayPlugins(rows: SourceRow[]): string[] {
  return [...new Set(rows
    .filter((row) => row.kind === "asset-data" && row.enabled)
    .filter((row) => !ACCOUNTED_SOURCES.includes(row.source) && !ACCOUNTED_SOURCES.includes(row.plugin))
    .filter((row) => row.plugin !== "?")
    .map((row) => row.plugin))];
}

const sourceCommand: CliCommandDef = {
  name: "independent",
  description: "Show or enforce the independent market-data baseline (no Gloom Cloud, no other source)",
  help: {
    group: CLI_COMMAND_GROUPS.app,
    usage: ["independent status", "independent match"],
    examples: ["independent status", "independent match"],
    sections: [{
      title: "Commands",
      lines: [
        "status   Which sources may answer, and whether the profile is on the baseline",
        "match    Move this profile onto the baseline: lock the independent source, turn the cloud off,",
        "         and disable any other plugin that answers with prices or news",
      ],
    }],
  },
  execute: async (args, ctx) => {
    const action = args[0] ?? "status";
    if (action !== "status" && action !== "match") ctx.fail("Usage: gloom independent status|match");
    await withCliServices(ctx, async (services) => {
      const config = services.config;
      const rows = sourceRows(services.services.pluginRegistry.capabilities, config);

      if (action === "status") {
        const lock = config.marketDataSource || "(none: any source may answer)";
        const cloud = (config.disabledSources ?? []).includes(CLOUD_SOURCE) ? "off" : "ON";
        const strays = strayPlugins(rows);
        process.stdout.write(`Lock: ${lock} \u00b7 Gloom Cloud: ${cloud}\n`);
        if (strays.length > 0) {
          process.stdout.write(`${strays.length} market-data plugin(s) still on outside the lock: ${strays.join(", ")}. Run gloom independent match.\n`);
        }
        process.stdout.write("\n");
        ctx.printResult({ data: rows }, {
          columns: [
            { key: "source", header: "Source" },
            { key: "kind", header: "Kind" },
            { key: "plugin", header: "Plugin" },
            { key: "enabled", header: "Enabled" },
            { key: "answers", header: "Answers" },
          ],
        });
        return;
      }

      // match: lock, turn the cloud off, and disable every other plugin that answers with prices or news.
      // The strays are read against the BASELINE we are about to write, not the lock in force: a profile
      // with no lock yet has every source "answering", and those are exactly the ones to switch off.
      const baseline = applyIndependentBaseline(config);
      // Only competing PRICE feeds are strays. The app's own news plugin (wire aggregation, panes) is not a
      // market-data source and disabling it would take the news UI away along with a plugin nobody installed
      // to compete with us.
      const strays = strayPlugins(rows);
      const changedPlugins = strays.filter((plugin) => !(baseline.config.disabledPlugins ?? []).includes(plugin));
      const next = changedPlugins.length > 0
        ? { ...baseline.config, disabledPlugins: [...(baseline.config.disabledPlugins ?? []), ...changedPlugins] }
        : baseline.config;
      const writes = baseline.changed || changedPlugins.length > 0;
      if (writes && !ctx.cliOptions.dryRun) await saveConfig(next);

      const notes: string[] = [];
      notes.push(`Lock: ${next.marketDataSource} (${baseline.changed ? "set" : "already set"})`);
      notes.push(`Gloom Cloud: ${(next.disabledSources ?? []).includes(CLOUD_SOURCE) ? "off" : "ON"}`);
      notes.push(changedPlugins.length > 0
        ? `Disabled ${changedPlugins.length} other market-data plugin(s): ${changedPlugins.join(", ")}`
        : "No other market-data plugin was answering");
      if (!rows.some((row) => row.source === INDEPENDENT_SOURCE)) {
        notes.push(`The independent source is not installed. Install it with: gloom install ./plugin`);
      }
      const verb = writes ? (ctx.cliOptions.dryRun ? "Would write" : "Wrote") : "Nothing to write for";
      process.stdout.write(`${notes.join("\n")}\n${verb} ${services.dataDir}\n`);
    });
  },
};

export { sourceCommand };
