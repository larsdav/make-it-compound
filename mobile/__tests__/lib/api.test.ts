/**
 * lib/api request plumbing — ApiError shape, the `{ error, code }` wire
 * contract, 204 handling, and Sentry's 401 exemption. Native modules are
 * mocked so the file loads in a node environment.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { api, ApiError } from "../../lib/api";

const { captureException } = vi.hoisted(() => ({ captureException: vi.fn() }));
vi.mock("@sentry/react-native", () => ({ captureException }));
vi.mock("react-native", () => ({ Platform: { OS: "ios" } }));
vi.mock("expo-constants", () => ({ default: { expoConfig: { version: "1.0.0" } } }));
vi.mock("../../lib/supabase", () => ({
  getAccessToken: vi.fn().mockResolvedValue("test-token"),
}));

const fetchMock = vi.fn();

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  captureException.mockReset();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("ApiError", () => {
  it("is an Error carrying status, code, and message", () => {
    const error = new ApiError(404, "not_found", "Resource not found");
    expect(error).toBeInstanceOf(Error);
    expect(error.status).toBe(404);
    expect(error.code).toBe("not_found");
    expect(error.message).toBe("Resource not found");
    expect(error.name).toBe("ApiError");
  });
});

describe("request", () => {
  it("returns parsed JSON on success and sends the bearer token", async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { accounts: [] }));
    const result = await api.accounts.list();
    expect(result).toEqual({ accounts: [] });

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toContain("/api/accounts");
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer test-token");
  });

  it("throws ApiError with the server's code + message on 4xx", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(403, { error: "Forbidden", code: "client_limit_reached" }),
    );
    const err = await api.coach.inviteClient("a@b.com").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).status).toBe(403);
    expect((err as ApiError).code).toBe("client_limit_reached");
    expect(captureException).toHaveBeenCalledTimes(1);
  });

  it("throws ApiError on 5xx even when the body isn't JSON", async () => {
    fetchMock.mockResolvedValue(new Response("<html>edge error</html>", { status: 502 }));
    const err = await api.accounts.list().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).status).toBe(502);
    expect((err as ApiError).code).toBe("unknown");
  });

  it("does NOT report 401s to Sentry (routine session expiry)", async () => {
    fetchMock.mockResolvedValue(jsonResponse(401, { error: "Unauthorized", code: "unauthorized" }));
    await expect(api.accounts.list()).rejects.toBeInstanceOf(ApiError);
    expect(captureException).not.toHaveBeenCalled();
  });

  it("does NOT report a method-summary 404 to Sentry (benign stale-method race)", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(404, { error: "No envelope setup", code: "not_found" }),
    );
    const err = await api.budgetMethod.envelope.summary().catch((e: unknown) => e);
    // The ApiError still surfaces so the section's error path runs...
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).status).toBe(404);
    // ...but it must not be reported as an error (expectStatuses: [404]).
    expect(captureException).not.toHaveBeenCalled();
  });

  it("does NOT report 5xx to Sentry (the server already reports those — no double-count)", async () => {
    fetchMock.mockResolvedValue(jsonResponse(500, { error: "boom", code: "server_error" }));
    await expect(api.budgetMethod.envelope.summary()).rejects.toBeInstanceOf(ApiError);
    expect(captureException).not.toHaveBeenCalled();
  });

  it("STILL reports an unexpected client-side 4xx to Sentry", async () => {
    fetchMock.mockResolvedValue(jsonResponse(400, { error: "bad", code: "bad_request" }));
    await expect(api.budgetMethod.envelope.summary()).rejects.toBeInstanceOf(ApiError);
    expect(captureException).toHaveBeenCalledTimes(1);
  });

  it("builds the version-gate query from platform + app version", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(200, {
        minimum: "1.0.0", latest: "1.0.0", storeUrl: "https://example",
        blocked: false, updateAvailable: false,
      }),
    );
    await api.mobile.version("ios", "1.2.3");
    const [url] = fetchMock.mock.calls[0] as [string];
    expect(url).toContain("/api/mobile/version?");
    expect(url).toContain("platform=ios");
    expect(url).toContain("version=1.2.3");
  });

  it("sends the literal accepted:true on legal re-accept", async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { ok: true, reaccepted: ["terms"] }));
    await api.legal.reaccept();
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toContain("/api/legal/reaccept");
    expect(JSON.parse(init.body as string)).toEqual({ accepted: true });
  });

  it("resolves undefined for 204 responses (note delete)", async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 204 }));
    await expect(api.coach.deleteNote("c1", "n1")).resolves.toBeUndefined();
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(init.method).toBe("DELETE");
  });
});
