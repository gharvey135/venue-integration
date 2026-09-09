import { describe, expect, it } from "vitest";
import { buildUrl, HttpClient, HttpError, parseRetryAfter, RetriesExhaustedError, TimeoutError } from "../src/http/client.js";

type Step = { status: number; body?: unknown; headers?: Record<string, string> } | { throw: Error } | { hang: true };

/** A fetch double that replays scripted responses and records every call plus every sleep. */
function fake(steps: Step[], options: { maxRetries?: number; timeoutMs?: number } = {}) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const sleeps: number[] = [];
  let i = 0;
  const fetchImpl: typeof fetch = (input, init) => {
    calls.push({ url: String(input), init: init ?? {} });
    const step = steps[i++];
    if (!step) throw new Error("fake fetch ran out of scripted responses");
    if ("throw" in step) return Promise.reject(step.throw);
    if ("hang" in step) {
      return new Promise((_, reject) => {
        init?.signal?.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })));
      });
    }
    return Promise.resolve(
      new Response(step.body === undefined ? null : JSON.stringify(step.body), {
        status: step.status,
        headers: { "content-type": "application/json", ...step.headers },
      }),
    );
  };
  const client = new HttpClient({
    baseUrl: "https://api.example.test/v1",
    headers: { authorization: "Bearer secret" },
    fetchImpl,
    sleep: (ms) => {
      sleeps.push(ms);
      return Promise.resolve();
    },
    random: () => 0.5,
    baseDelayMs: 100,
    maxRetries: options.maxRetries ?? 3,
    timeoutMs: options.timeoutMs ?? 10_000,
  });
  return { client, calls, sleeps };
}

describe("HttpClient", () => {
  it("builds URLs from base, path, and query, and injects auth headers", async () => {
    const { client, calls } = fake([{ status: 200, body: { ok: true } }]);
    const result = await client.getJson<{ ok: boolean }>("/reservations", { date: "2026-09-04", page: 2, skip: undefined });
    expect(result).toEqual({ ok: true });
    expect(calls[0]?.url).toBe("https://api.example.test/v1/reservations?date=2026-09-04&page=2");
    expect((calls[0]?.init.headers as Record<string, string>)["authorization"]).toBe("Bearer secret");
  });

  it("retries 429 after the Retry-After delay and then succeeds", async () => {
    const { client, calls, sleeps } = fake([
      { status: 429, body: { error: "slow down" }, headers: { "retry-after": "2" } },
      { status: 200, body: { ok: 1 } },
    ]);
    await expect(client.getJson("/x")).resolves.toEqual({ ok: 1 });
    expect(calls).toHaveLength(2);
    expect(sleeps).toEqual([2000]);
  });

  it("retries 5xx with exponential backoff and jitter, then succeeds", async () => {
    const { client, calls, sleeps } = fake([{ status: 503 }, { status: 502 }, { status: 200, body: [] }]);
    await expect(client.getJson("/x")).resolves.toEqual([]);
    expect(calls).toHaveLength(3);
    // base 100ms * 2^attempt, scaled by (0.5 + 0.5) with random() fixed at 0.5.
    expect(sleeps).toEqual([100, 200]);
  });

  it("does not retry 4xx and surfaces status plus a body snippet", async () => {
    const { client, calls, sleeps } = fake([{ status: 404, body: { message: "no such venue" } }]);
    const err = await client.getJson("/venues/nope").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(HttpError);
    expect((err as HttpError).status).toBe(404);
    expect((err as HttpError).bodySnippet).toContain("no such venue");
    expect((err as HttpError).retryable).toBe(false);
    expect(calls).toHaveLength(1);
    expect(sleeps).toEqual([]);
  });

  it("gives up after maxRetries and wraps the last error", async () => {
    const { client, calls } = fake([{ status: 500 }, { status: 500 }, { status: 500 }], { maxRetries: 2 });
    const err = await client.getJson("/x").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(RetriesExhaustedError);
    expect((err as RetriesExhaustedError).attempts).toBe(3);
    expect((err as RetriesExhaustedError).last).toBeInstanceOf(HttpError);
    expect(calls).toHaveLength(3);
  });

  it("retries network errors", async () => {
    const { client, calls } = fake([{ throw: new TypeError("fetch failed") }, { status: 200, body: { ok: true } }]);
    await expect(client.getJson("/x")).resolves.toEqual({ ok: true });
    expect(calls).toHaveLength(2);
  });

  it("times out a hanging request and retries it", async () => {
    const { client, calls } = fake([{ hang: true }, { status: 200, body: "later" }], { timeoutMs: 20 });
    await expect(client.getJson("/slow")).resolves.toBe("later");
    expect(calls).toHaveLength(2);
  });

  it("reports a timeout when every attempt hangs", async () => {
    const { client } = fake([{ hang: true }], { timeoutMs: 10, maxRetries: 0 });
    const err = await client.getJson("/slow").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(RetriesExhaustedError);
    expect((err as RetriesExhaustedError).last).toBeInstanceOf(TimeoutError);
  });

  it("posts JSON bodies with a content-type header", async () => {
    const { client, calls } = fake([{ status: 200, body: { token: "t" } }]);
    await client.postJson("/login", { clientId: "a" });
    const init = calls[0]?.init;
    expect(init?.method).toBe("POST");
    expect(init?.body).toBe('{"clientId":"a"}');
    expect((init?.headers as Record<string, string>)["content-type"]).toBe("application/json");
  });

  it("caps backoff at maxDelayMs", () => {
    const client = new HttpClient({ baseUrl: "https://x", baseDelayMs: 1000, maxDelayMs: 5000, random: () => 0.5 });
    expect(client.backoffDelay(10)).toBe(5000);
  });
});

describe("helpers", () => {
  it("parseRetryAfter handles seconds, HTTP dates, and junk", () => {
    expect(parseRetryAfter("5")).toBe(5000);
    const now = Date.parse("2026-09-05T03:00:00Z");
    expect(parseRetryAfter("Sat, 05 Sep 2026 03:00:30 GMT", now)).toBe(30_000);
    expect(parseRetryAfter("Sat, 05 Sep 2026 02:00:00 GMT", now)).toBe(0);
    expect(parseRetryAfter("soon")).toBeNull();
    expect(parseRetryAfter(null)).toBeNull();
  });

  it("buildUrl keeps base path segments and skips null query values", () => {
    expect(buildUrl("https://h/api/v2", "/checks", { a: 1, b: null, c: "x y" })).toBe("https://h/api/v2/checks?a=1&c=x+y");
    expect(buildUrl("https://h/api/v2/", "checks")).toBe("https://h/api/v2/checks");
  });
});
