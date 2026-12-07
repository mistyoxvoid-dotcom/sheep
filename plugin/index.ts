import { assetDataProvider, newsProvider } from "gloomberb/capabilities";
import type { GloomPlugin } from "gloomberb/types/plugin";
import { createNewsProvider } from "./src/news.ts";
import { BasisPane } from "./src/panes/basis.tsx";
import { basisCommand } from "./src/cli/basis-command.ts";
import { createIndependentProvider, PROVIDER_ID, PROVIDER_NAME, PROVIDER_PRIORITY } from "./src/provider.ts";

/**
 * Gloom Independent.
 *
 * One market-data capability and one news capability, both at priority 10 so they answer before Gloom
 * Cloud (100) and before any marketplace data plugin (1000 by default). The fork also locks the profile
 * onto this source id, so a plugin installed later cannot take the ticker back by accident.
 *
 * `setup` warns when the profile is not on that baseline: an install alone does not move an existing
 * config, and a reader who installs this and still sees cloud prices would rightly call it broken.
 */
const plugin: GloomPlugin = {
  id: PROVIDER_ID,
  name: PROVIDER_NAME,
  version: "2.0.0",
  description: "Every price, change, headline and basis number straight from the venue, with no Gloom Cloud",
  targets: ["cli", "tui", "desktop", "web"],
  hosts: [
    "api.binance.com",
    "fapi.binance.com",
    "api.hyperliquid.xyz",
    "query1.finance.yahoo.com",
    "feeds.finance.yahoo.com",
    "feeds.content.dowjones.io",
    "www.coindesk.com",
    "cointelegraph.com",
    "feeds.arstechnica.com",
  ],
  homepage: "https://github.com/mistyoxvoid-dotcom/sheep",

  capabilities: [
    { ...assetDataProvider(createIndependentProvider()), priority: PROVIDER_PRIORITY },
    newsProvider({
      id: PROVIDER_ID,
      name: "Gloom Independent News",
      priority: PROVIDER_PRIORITY,
      provider: createNewsProvider(),
    }),
  ],

  cliCommands: [basisCommand],

  panes: [
    { id: "basis", name: "Perp Basis", icon: "B", component: BasisPane, defaultPosition: "right", defaultMode: "floating" },
  ],

  paneTemplates: [
    {
      id: "basis",
      paneId: "basis",
      label: "Perp Basis",
      description: "Spot versus perpetual basis, funding as a daily rate and APR, with a live spread chart",
      shortcut: { prefix: "BASIS" },
      createInstance: () => ({ placement: "floating" }),
    },
  ],

  setup(ctx) {
    const config = ctx.getConfig() as { disabledSources?: string[]; marketDataSource?: string };
    const cloudOff = (config.disabledSources ?? []).includes("gloomberb-cloud");
    if (config.marketDataSource !== PROVIDER_ID || !cloudOff) {
      ctx.log.warn(
        "This profile is not on the independent baseline: market data may still reach another source. "
        + "Run `gloom independent match` to lock gloom-independent, turn Gloom Cloud off and disable any other "
        + "market-data plugin.",
      );
    }
  },
};

export default plugin;
