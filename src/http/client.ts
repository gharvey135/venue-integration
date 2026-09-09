/**
 * Minimal fetch wrapper with the behaviors every vendor integration needs:
 * base URL, auth header injection, per-request timeout, and retry with
 * exponential backoff plus jitter on 429, 5xx, timeouts, and network errors.
 * Honors Retry-After. Never retries other 4xx.
 *
 * fetch, sleep, and random are injectable so retry behavior is unit-testable
 * without a network or real timers.
 */

import type { JsonTransport, Query } from "../sources/transport.js";

export interface HttpClientOptions {
  baseUrl: string;
  /** Static headers sent with every request (Authorization, vendor ids). */
  headers?: Record<string, string>;
  timeoutMs?: number;
  maxRetries?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
}

export interface RequestOptions {
  method?: "GET" | "POST" | "PUT" | "DELETE";
  query?: Query;
  body?: unknown;
  headers?: Record<string, string>;
}

export class HttpError extends Error {
  override name = "HttpError";
  constructor(
    public readonly status: number,
    public readonly method: string,
    public readonly url: string,
    public readonly bodySnippet: string,
    public readonly retryAfterMs: number | null,
  ) {
    super(`${method} ${url} failed with HTTP ${status}${bodySnippet ? `: ${bodySnippet}` : ""}`);
  }
  get retryable(): boolean {
    return this.status === 429 || this.status >= 500;
  }
}

export class TimeoutError extends Error {
  override name = "TimeoutError";
  constructor(method: string, url: string, timeoutMs: number) {
    super(`${method} ${url} timed out after ${timeoutMs}ms`);
  }
}

export class NetworkError extends Error {
  override name = "NetworkError";
  constructor(method: string, url: string, cause: unknown) {
    super(`${method} ${url} network error: ${cause instanceof Error ? cause.message : String(cause)}`, { cause });
  }
}

export class RetriesExhaustedError extends Error {
  override name = "RetriesExhaustedError";
  constructor(
    public readonly attempts: number,
    public readonly last: Error,
  ) {
    super(`Gave up after ${attempts} attempt${attempts === 1 ? "" : "s"}: ${last.message}`, { cause: last });
  }
}

const SNIPPET_LENGTH = 200;

/** Parse a Retry-After header: delay-seconds or an HTTP-date. Returns null when absent or unparseable. */
export function parseRetryAfter(value: string | null, now: number = Date.now()): number | null {
  if (value === null) return null;
  const trimmed = value.trim();
  if (/^\d+$/.test(trimmed)) return Number(trimmed) * 1000;
  const date = Date.parse(trimmed);
  if (Number.isNaN(date)) return null;
  return Math.max(0, date - now);
}

export function buildUrl(baseUrl: string, path: string, query?: Query): string {
  const url = new URL(path.replace(/^\//, ""), baseUrl.endsWith("/") ? baseUrl : `${baseUrl}/`);
  if (query) {
    for (const [key, value] of Object.entries(query)) {
      if (value !== undefined && value !== null) url.searchParams.set(key, String(value));
    }
  }
  return url.toString();
}

export class HttpClient implements JsonTransport {
  private readonly baseUrl: string;
  private readonly headers: Record<string, string>;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;
  private readonly baseDelayMs: number;
  private readonly maxDelayMs: number;
  private readonly fetchImpl: typeof fetch;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly random: () => number;

  constructor(options: HttpClientOptions) {
    this.baseUrl = options.baseUrl;
    this.headers = options.headers ?? {};
    this.timeoutMs = options.timeoutMs ?? 10_000;
    this.maxRetries = options.maxRetries ?? 3;
    this.baseDelayMs = options.baseDelayMs ?? 300;
    this.maxDelayMs = options.maxDelayMs ?? 10_000;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.random = options.random ?? Math.random;
  }

  getJson<T>(path: string, query?: Query, headers?: Record<string, string>): Promise<T> {
    return this.request<T>(path, { method: "GET", ...(query ? { query } : {}), ...(headers ? { headers } : {}) });
  }

  postJson<T>(path: string, body: unknown, query?: Query, headers?: Record<string, string>): Promise<T> {
    return this.request<T>(path, { method: "POST", body, ...(query ? { query } : {}), ...(headers ? { headers } : {}) });
  }

  /** Exponential backoff with jitter: base * 2^attempt, scaled by [0.5, 1.5), capped. */
  backoffDelay(attempt: number): number {
    const exp = Math.min(this.maxDelayMs, this.baseDelayMs * 2 ** attempt);
    return Math.round(exp * (0.5 + this.random()));
  }

  async request<T>(path: string, options: RequestOptions = {}): Promise<T> {
    const method = options.method ?? "GET";
    const url = buildUrl(this.baseUrl, path, options.query);
    const headers: Record<string, string> = { accept: "application/json", ...this.headers, ...options.headers };
    let body: string | undefined;
    if (options.body !== undefined) {
      headers["content-type"] = "application/json";
      body = JSON.stringify(options.body);
    }

    let lastError: Error | undefined;
    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      let response: Response;
      try {
        response = await this.fetchOnce(method, url, headers, body);
      } catch (err) {
        lastError = err as Error;
        if (attempt < this.maxRetries) {
          await this.sleep(this.backoffDelay(attempt));
          continue;
        }
        throw new RetriesExhaustedError(attempt + 1, lastError);
      }

      if (response.ok) {
        if (response.status === 204) return undefined as T;
        return (await response.json()) as T;
      }

      const snippet = (await response.text().catch(() => "")).slice(0, SNIPPET_LENGTH).replace(/\s+/g, " ").trim();
      const retryAfterMs = parseRetryAfter(response.headers.get("retry-after"));
      const error = new HttpError(response.status, method, url, snippet, retryAfterMs);
      if (!error.retryable) throw error;
      lastError = error;
      if (attempt < this.maxRetries) {
        await this.sleep(retryAfterMs ?? this.backoffDelay(attempt));
        continue;
      }
      throw new RetriesExhaustedError(attempt + 1, error);
    }
    /* istanbul ignore next: loop always returns or throws */
    throw lastError ?? new Error("unreachable");
  }

  private async fetchOnce(method: string, url: string, headers: Record<string, string>, body: string | undefined): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      return await this.fetchImpl(url, { method, headers, signal: controller.signal, ...(body === undefined ? {} : { body }) });
    } catch (err) {
      if (controller.signal.aborted || (err instanceof Error && err.name === "AbortError")) {
        throw new TimeoutError(method, url, this.timeoutMs);
      }
      throw new NetworkError(method, url, err);
    } finally {
      clearTimeout(timer);
    }
  }
}
