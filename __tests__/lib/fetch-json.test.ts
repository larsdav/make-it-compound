/**
 * fetch-json: timeout + opt-in retry semantics.
 *
 * Pins the contract callers depend on:
 *   • a stalled response rejects with FetchTimeoutError (not an infinite hang)
 *   • 5xx/429 are retried up to `retries`; 4xx never is
 *   • a thrown fetch (network) is retried; total attempts = retries + 1
 *   • the caller's own abort propagates and isn't swallowed by the retry loop
 *   • an empty/non-JSON body yields data:null rather than throwing
 */

import { fetchJson, fetchWithTimeout, FetchTimeoutError } from "@/lib/fetch-json";

function jsonResponse(status: number, body: unknown): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as unknown as Response;
}

afterEach(() => {
  jest.restoreAllMocks();
  // @ts-expect-error test cleanup
  delete global.fetch;
});

describe("fetchWithTimeout", () => {
  it("rejects with FetchTimeoutError when the response never arrives", async () => {
    // fetch that respects the abort signal it's handed (like the real one).
    global.fetch = jest.fn((_input: unknown, init?: { signal?: AbortSignal }) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () =>
          reject(new DOMException("aborted", "AbortError")),
        );
      }),
    ) as unknown as typeof fetch;

    await expect(
      fetchWithTimeout("/api/slow", { timeoutMs: 20 }),
    ).rejects.toBeInstanceOf(FetchTimeoutError);
  });

  it("returns the response when it arrives before the timeout", async () => {
    global.fetch = jest.fn().mockResolvedValue(jsonResponse(200, { ok: true }));
    const res = await fetchWithTimeout("/api/fast", { timeoutMs: 1000 });
    expect(res.status).toBe(200);
  });
});

describe("fetchJson — retry", () => {
  it("does NOT retry by default (retries: 0)", async () => {
    const fetchMock = jest.fn().mockResolvedValue(jsonResponse(503, { error: "down" }));
    global.fetch = fetchMock as unknown as typeof fetch;

    const res = await fetchJson("/api/x");
    expect(res.status).toBe(503);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("retries a 503 up to `retries`, then returns the last response", async () => {
    const fetchMock = jest.fn().mockResolvedValue(jsonResponse(503, { error: "down" }));
    global.fetch = fetchMock as unknown as typeof fetch;

    const res = await fetchJson("/api/x", { retries: 2, retryBackoffMs: 1 });
    expect(res.status).toBe(503);
    expect(fetchMock).toHaveBeenCalledTimes(3); // 1 + 2 retries
  });

  it("succeeds on a retry after a transient 500", async () => {
    const fetchMock = jest
      .fn()
      .mockResolvedValueOnce(jsonResponse(500, { error: "blip" }))
      .mockResolvedValueOnce(jsonResponse(200, { ok: true }));
    global.fetch = fetchMock as unknown as typeof fetch;

    const res = await fetchJson<{ ok: boolean }>("/api/x", { retries: 1, retryBackoffMs: 1 });
    expect(res.ok).toBe(true);
    expect(res.data).toEqual({ ok: true });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("never retries a 4xx", async () => {
    const fetchMock = jest.fn().mockResolvedValue(jsonResponse(400, { error: "bad" }));
    global.fetch = fetchMock as unknown as typeof fetch;

    const res = await fetchJson("/api/x", { retries: 3, retryBackoffMs: 1 });
    expect(res.status).toBe(400);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("retries a thrown (network) fetch, then rethrows after exhausting attempts", async () => {
    const fetchMock = jest.fn().mockRejectedValue(new TypeError("Failed to fetch"));
    global.fetch = fetchMock as unknown as typeof fetch;

    await expect(
      fetchJson("/api/x", { retries: 2, retryBackoffMs: 1 }),
    ).rejects.toThrow(/Failed to fetch/);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("does not swallow the caller's own abort in the retry loop", async () => {
    const controller = new AbortController();
    controller.abort();
    const fetchMock = jest.fn().mockRejectedValue(new DOMException("aborted", "AbortError"));
    global.fetch = fetchMock as unknown as typeof fetch;

    await expect(
      fetchJson("/api/x", { retries: 3, retryBackoffMs: 1, signal: controller.signal }),
    ).rejects.toBeInstanceOf(DOMException);
    // Aborted before any retry budget is spent.
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("fetchJson — body parsing", () => {
  it("returns data:null for an empty / non-JSON body instead of throwing", async () => {
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      status: 204,
      json: async () => {
        throw new SyntaxError("Unexpected end of JSON input");
      },
    }) as unknown as typeof fetch;

    const res = await fetchJson("/api/empty");
    expect(res.ok).toBe(true);
    expect(res.data).toBeNull();
  });
});
