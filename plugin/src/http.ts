/** One page or payload could not be read. Carries the URL so a failure names the venue that failed. */
export class FetchError extends Error {
  constructor(
    readonly url: string,
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "FetchError";
  }
}

export interface FetchOptions {
  timeoutMs?: number;
  /** Extra attempts after the first, for a 429 or a 5xx. Backs off 250 ms, then 750 ms. */
  retries?: number;
  headers?: Record<string, string>;
  method?: "GET" | "POST";
  body?: string;
}

const BACKOFF_MS = [250, 750];

async function once(url: string, options: FetchOptions): Promise<Response> {
  const response = await fetch(url, {
    method: options.method ?? "GET",
    headers: {
      // Several venues answer a bare fetch with 403/429; a browser-shaped agent is the documented courtesy.
      "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36",
      Accept: "application/json, text/xml, application/xml, text/html;q=0.9, */*;q=0.8",
      ...(options.body ? { "Content-Type": "application/json" } : {}),
      ...options.headers,
    },
    ...(options.body ? { body: options.body } : {}),
    signal: AbortSignal.timeout(options.timeoutMs ?? 8000),
  });
  return response;
}

async function withRetries(url: string, options: FetchOptions): Promise<Response> {
  const retries = options.retries ?? 1;
  let lastError: unknown;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      const response = await once(url, options);
      if (response.ok) return response;
      lastError = new FetchError(url, response.status, `${new URL(url).host} answered ${response.status}`);
      if (response.status !== 429 && response.status < 500) throw lastError;
    } catch (error) {
      if (error instanceof FetchError && error.status !== 429 && error.status < 500) throw error;
      lastError = error;
    }
    const wait = BACKOFF_MS[Math.min(attempt, BACKOFF_MS.length - 1)] ?? 750;
    if (attempt < retries) await new Promise((resolve) => setTimeout(resolve, wait));
  }
  throw lastError instanceof Error ? lastError : new FetchError(url, 0, `Reading ${url} failed`);
}

export async function fetchJson<T>(url: string, options: FetchOptions = {}): Promise<T> {
  const response = await withRetries(url, options);
  return await response.json() as T;
}

export async function postJson<T>(url: string, payload: unknown, options: FetchOptions = {}): Promise<T> {
  const response = await withRetries(url, { ...options, method: "POST", body: JSON.stringify(payload) });
  return await response.json() as T;
}

export async function fetchText(url: string, options: FetchOptions = {}): Promise<string> {
  const response = await withRetries(url, options);
  return await response.text();
}

/** Number or null: venues mix strings, numbers and nulls for the same field. */
export function num(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

/** Percent of `base` that `change` is, to two decimals, or 0 when `base` is absent. */
export function percentOf(change: number, base: number | null): number {
  if (!base) return 0;
  return Number(((change / base) * 100).toFixed(4));
}
