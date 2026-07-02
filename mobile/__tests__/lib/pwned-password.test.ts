/**
 * lib/pwned-password — the HIBP k-anonymity breach check. Two contracts:
 * PRIVACY (only the first 5 hex chars of the SHA-1 ever leave the device)
 * and FAIL-OPEN (any network/HTTP hiccup resolves false so a HIBP outage
 * never blocks setting a password).
 *
 * The module short-circuits under NODE_ENV=test (so the app's own callers
 * skip the network in jest/vitest) — these tests flip NODE_ENV to exercise
 * the real path with a mocked digest + fetch.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Fixed fake SHA-1 (lowercase from expo-crypto; the module uppercases).
// vi.hoisted: the vi.mock factory is hoisted above ordinary consts.
const { FAKE_HASH, PREFIX, SUFFIX } = vi.hoisted(() => ({
  FAKE_HASH: "abcdef0123456789abcdef0123456789abcdef01",
  PREFIX: "ABCDE",
  SUFFIX: "F0123456789ABCDEF0123456789ABCDEF01",
}));

vi.mock("expo-crypto", () => ({
  CryptoDigestAlgorithm: { SHA1: "SHA-1" },
  digestStringAsync: vi.fn().mockResolvedValue(FAKE_HASH),
}));

import { isPasswordPwned } from "../../lib/pwned-password";

const fetchMock = vi.fn();
const originalNodeEnv = process.env.NODE_ENV;

beforeEach(() => {
  process.env.NODE_ENV = "development"; // bypass the in-test short-circuit
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
});

afterEach(() => {
  process.env.NODE_ENV = originalNodeEnv;
  vi.unstubAllGlobals();
});

function rangeResponse(body: string, status = 200): Response {
  return new Response(body, { status });
}

describe("isPasswordPwned", () => {
  it("sends ONLY the 5-char hash prefix — never the password or full hash", async () => {
    fetchMock.mockResolvedValue(rangeResponse(""));
    await isPasswordPwned("hunter2");
    const url = fetchMock.mock.calls[0]![0] as string;
    expect(url).toBe(`https://api.pwnedpasswords.com/range/${PREFIX}`);
    expect(url).not.toContain(SUFFIX);
    expect(url).not.toContain("hunter2");
  });

  it("returns true when the suffix appears with a positive count", async () => {
    fetchMock.mockResolvedValue(
      rangeResponse(`0018A45C4D1DEF81644B54AB7F969B88D65:3\n${SUFFIX}:42\n`),
    );
    await expect(isPasswordPwned("hunter2")).resolves.toBe(true);
  });

  it("returns false when the suffix is absent (clean password)", async () => {
    fetchMock.mockResolvedValue(rangeResponse("0018A45C4D1DEF81644B54AB7F969B88D65:3\n"));
    await expect(isPasswordPwned("hunter2")).resolves.toBe(false);
  });

  it("returns false for a zero-count padding line (Add-Padding entries)", async () => {
    fetchMock.mockResolvedValue(rangeResponse(`${SUFFIX}:0\n`));
    await expect(isPasswordPwned("hunter2")).resolves.toBe(false);
  });

  it("fails OPEN on a non-2xx response", async () => {
    fetchMock.mockResolvedValue(rangeResponse("", 503));
    await expect(isPasswordPwned("hunter2")).resolves.toBe(false);
  });

  it("fails OPEN on a network error", async () => {
    fetchMock.mockRejectedValue(new TypeError("Network request failed"));
    await expect(isPasswordPwned("hunter2")).resolves.toBe(false);
  });

  it("short-circuits to false under NODE_ENV=test without touching the network", async () => {
    process.env.NODE_ENV = "test";
    await expect(isPasswordPwned("hunter2")).resolves.toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
