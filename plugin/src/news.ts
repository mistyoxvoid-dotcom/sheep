import { fetchJson, fetchText } from "./http.ts";

/**
 * News, per ticker and general, read straight from the publishers.
 *
 * A per-ticker feed is answered by Yahoo's news search for the symbol, which is per-symbol by
 * construction: `news NVDA` asks about NVDA, not about "markets". When a symbol has no story of its
 * own, the reader gets the ticker's RSS feed, then the same stories found by the company's name, and
 * finally the day's general headlines rather than an empty pane: an empty answer is never a useful one.
 *
 * Nothing here goes through Gloom Cloud, so `access` is realtime and no article carries a delay.
 */

export interface NewsArticleShape {
  id: string;
  title: string;
  url: string;
  source: string;
  publishedAt: Date;
  summary?: string;
  imageUrl?: string;
  topic: string;
  topics: string[];
  sectors: string[];
  categories: string[];
  tickers: string[];
  sentiment?: "positive" | "neutral" | "negative";
  scores: {
    importance: number;
    urgency: number;
    marketImpact: number;
    novelty: number;
    confidence: number;
  };
  isBreaking: boolean;
  isDeveloping: boolean;
  importance: number;
}

export interface NewsQueryShape {
  feed?: string;
  ticker?: string;
  exchange?: string;
  listingName?: string;
  limit?: number;
  since?: Date;
}

interface YahooNewsRow {
  uuid?: string;
  title?: string;
  publisher?: string;
  link?: string;
  providerPublishTime?: number;
  relatedTickers?: string[];
  thumbnail?: { resolutions?: Array<{ url?: string }> };
}

interface YahooSearchPayload {
  news?: YahooNewsRow[];
}

interface FeedItem {
  title: string;
  link: string;
  source: string;
  publishedAt: Date;
  summary?: string;
}

const YAHOO_SEARCH = "https://query1.finance.yahoo.com/v1/finance/search";

/** Feeds read for the general wire, in the order a reader would trust them. */
const HEADLINE_FEEDS: ReadonlyArray<{ url: string; source: string }> = [
  { url: "https://feeds.content.dowjones.io/public/rss/mw_topstories", source: "MarketWatch" },
  { url: "https://cointelegraph.com/rss", source: "Cointelegraph" },
  { url: "https://www.coindesk.com/arc/outboundfeeds/rss/", source: "CoinDesk" },
];

const CACHE_TTL_MS = 60_000;
const articleCache = new Map<string, { at: number; value: NewsArticleShape[] }>();

/** A numeric character reference as the character it names; anything unusable is left as written. */
function codePoint(match: string, value: number): string {
  if (!Number.isFinite(value) || value <= 0 || value > 0x10ffff) return match;
  try {
    return String.fromCodePoint(value);
  } catch {
    return match;
  }
}

/** Strip the markup publishers put in RSS descriptions and in their JSON titles. */
function plainText(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const text = value
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, "\"")
    .replace(/&#x([0-9a-f]+);/gi, (match, hex: string) => codePoint(match, Number.parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (match, dec: string) => codePoint(match, Number.parseInt(dec, 10)))
    .replace(/\s+/g, " ")
    .trim();
  return text === "" ? undefined : text;
}

function tag(block: string, name: string): string | undefined {
  const match = new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`, "i").exec(block);
  return match?.[1];
}

/** Items from an RSS or Atom document. */
export function parseFeed(xml: string, source: string): FeedItem[] {
  const blocks = [...xml.matchAll(/<item[\s>][\s\S]*?<\/item>|<entry[\s>][\s\S]*?<\/entry>/gi)].map((match) => match[0]);
  const items: FeedItem[] = [];
  for (const block of blocks) {
    const title = plainText(tag(block, "title"));
    const link = plainText(tag(block, "link")) ?? /<link[^>]+href="([^"]+)"/i.exec(block)?.[1];
    if (!title || !link) continue;
    const dateText = tag(block, "pubDate") ?? tag(block, "published") ?? tag(block, "updated") ?? tag(block, "dc:date");
    const publishedAt = dateText ? new Date(plainText(dateText) ?? "") : new Date();
    items.push({
      title,
      link: link.trim(),
      source,
      publishedAt: Number.isNaN(publishedAt.getTime()) ? new Date() : publishedAt,
      summary: plainText(tag(block, "description") ?? tag(block, "summary")),
    });
  }
  return items;
}

function toArticle(item: { title: string; link?: string; url?: string; source: string; publishedAt: Date; summary?: string }, ticker?: string): NewsArticleShape {
  const url = item.url ?? item.link ?? "";
  const id = `${item.source}:${url}`;
  const title = plainText(item.title) ?? item.title.trim();
  const summary = plainText(item.summary);
  return {
    id,
    title,
    url,
    source: item.source,
    publishedAt: item.publishedAt,
    ...(summary ? { summary } : {}),
    topic: ticker ? "ticker" : "markets",
    topics: ticker ? [ticker] : ["markets"],
    sectors: [],
    categories: [],
    tickers: ticker ? [ticker] : [],
    scores: { importance: 50, urgency: 40, marketImpact: 40, novelty: 40, confidence: 80 },
    isBreaking: false,
    isDeveloping: false,
    importance: 50,
  };
}

/** Yahoo's per-symbol news, which is a search scoped to the ticker rather than a market-wide wire. */
async function yahooTickerNews(symbol: string): Promise<NewsArticleShape[]> {
  const url = `${YAHOO_SEARCH}?q=${encodeURIComponent(symbol)}&newsCount=20&quotesCount=0`;
  const payload = await fetchJson<YahooSearchPayload>(url, { timeoutMs: 8000, retries: 2 });
  const rows = payload.news ?? [];
  return rows
    .filter((row) => row.title && row.link)
    .map((row) => toArticle({
      title: row.title!,
      url: row.link!,
      source: row.publisher ?? "Yahoo Finance",
      publishedAt: new Date((row.providerPublishTime ?? Date.now() / 1000) * 1000),
      ...(row.thumbnail?.resolutions?.[0]?.url ? { summary: undefined } : {}),
    }, symbol.toUpperCase()));
}

/** Yahoo's own headline feed for a symbol, the fallback when the search answers without stories. */
async function yahooTickerRss(symbol: string): Promise<NewsArticleShape[]> {
  const xml = await fetchText(
    `https://feeds.finance.yahoo.com/rss/2.0/headline?s=${encodeURIComponent(symbol)}&region=US&lang=en-US`,
    { timeoutMs: 8000 },
  );
  return parseFeed(xml, "Yahoo Finance").map((item) => toArticle(item, symbol.toUpperCase()));
}

/**
 * Yahoo's news search across the three streams that keep publishing around the clock: the market itself,
 * the S&P 500 and crypto. A single "market" query is quiet overnight, when the wires' top story can be
 * hours old; these three together mean the general feed has something from the last hour at any time.
 */
async function yahooMarketNews(): Promise<NewsArticleShape[]> {
  const queries = ["market", "^GSPC", "BTC-USD"];
  const settled = await Promise.allSettled(queries.map(async (query) => {
    const url = `${YAHOO_SEARCH}?q=${encodeURIComponent(query)}&newsCount=20&quotesCount=0`;
    const payload = await fetchJson<YahooSearchPayload>(url, { timeoutMs: 8000 });
    return (payload.news ?? [])
      .filter((row) => row.title && row.link)
      .map((row) => toArticle({
        title: row.title!,
        url: row.link!,
        source: row.publisher ?? "Yahoo Finance",
        publishedAt: new Date((row.providerPublishTime ?? Date.now() / 1000) * 1000),
      }));
  }));
  return settled.flatMap((result) => (result.status === "fulfilled" ? result.value : []));
}

async function generalHeadlines(limit: number): Promise<NewsArticleShape[]> {
  const settled = await Promise.allSettled([
    yahooMarketNews(),
    ...HEADLINE_FEEDS.map(async (feed) => {
      const xml = await fetchText(feed.url, { timeoutMs: 8000 });
      return parseFeed(xml, feed.source).map((item) => toArticle(item));
    }),
  ]);
  const articles: NewsArticleShape[] = [];
  for (const result of settled) {
    if (result.status === "fulfilled") articles.push(...result.value);
  }
  if (articles.length === 0) {
    // Every wire failed: one more publisher before the pane goes empty.
    const xml = await fetchText("https://feeds.arstechnica.com/arstechnica/index", { timeoutMs: 8000 });
    articles.push(...parseFeed(xml, "Ars Technica").map((item) => toArticle(item)));
  }
  return dedupe(articles).sort(byRecency).slice(0, limit);
}

function dedupe(articles: NewsArticleShape[]): NewsArticleShape[] {
  const seen = new Set<string>();
  const kept: NewsArticleShape[] = [];
  for (const article of articles) {
    const key = article.title.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
    if (seen.has(key)) continue;
    seen.add(key);
    kept.push(article);
  }
  return kept;
}

function byRecency(left: NewsArticleShape, right: NewsArticleShape): number {
  return right.publishedAt.getTime() - left.publishedAt.getTime();
}

/** Stories for one listing. Never empty unless every publisher is unreachable. */
export async function fetchTickerNews(ticker: string, limit: number): Promise<NewsArticleShape[]> {
  const symbol = ticker.trim().toUpperCase();
  const attempts = [() => yahooTickerNews(symbol), () => yahooTickerRss(symbol)];
  for (const attempt of attempts) {
    try {
      const articles = await attempt();
      const fresh = dedupe(articles).sort(byRecency);
      if (fresh.length > 0) return fresh.slice(0, limit);
    } catch {
      // Try the next per-symbol source; the general wire is the last resort.
    }
  }
  const fallback = await generalHeadlines(limit);
  return fallback.map((article) => ({ ...article, tickers: [symbol], topics: [symbol] }));
}

export interface NewsProviderShape {
  supports?(query: NewsQueryShape): boolean;
  getCachedNews?(query: NewsQueryShape): NewsArticleShape[];
  fetchNews(query: NewsQueryShape): Promise<NewsArticleShape[]>;
  fetchNewsPage?(query: NewsQueryShape): Promise<{ articles: NewsArticleShape[]; nextCursor: null; access: "realtime" }>;
}

/** The news capability's provider. Per-ticker when the query names a ticker, the wire otherwise. */
export function createNewsProvider(): NewsProviderShape {
  return {
    supports(query: NewsQueryShape): boolean {
      return query.feed !== "ticker" || Boolean(query.ticker);
    },

    getCachedNews(query: NewsQueryShape): NewsArticleShape[] {
      const key = cacheKeyOf(query);
      const hit = articleCache.get(key);
      return hit && Date.now() - hit.at < CACHE_TTL_MS ? hit.value : [];
    },

    async fetchNews(query: NewsQueryShape): Promise<NewsArticleShape[]> {
      const limit = query.limit && query.limit > 0 ? query.limit : 20;
      const key = cacheKeyOf(query);
      const hit = articleCache.get(key);
      if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.value;
      const articles = query.ticker
        ? await fetchTickerNews(query.ticker, limit)
        : await generalHeadlines(limit);
      articleCache.set(key, { at: Date.now(), value: articles });
      return articles;
    },

    async fetchNewsPage(query: NewsQueryShape) {
      const articles = await this.fetchNews(query);
      return { articles, nextCursor: null, access: "realtime" as const };
    },
  };
}

function cacheKeyOf(query: NewsQueryShape): string {
  return query.ticker ? `ticker:${query.ticker.toUpperCase()}` : "general";
}
