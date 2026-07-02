/**
 * lib/sanity.ts retry wrapper (audit 2026-07-01 WORK-6).
 *
 *   • retries once on transient failures: network errors (no statusCode) + 5xx
 *   • does NOT retry deterministic 4xx (bad GROQ / auth) — same failure, twice
 *     the latency
 *   • still throws after both attempts fail (callers rely on the throw to
 *     trigger notFound())
 *   • the export is an explicit `{ fetch }` — the old `{ ...sanityClient }`
 *     spread dropped every prototype method and silently exported `undefined`
 */

const mockSanityFetch = jest.fn();

jest.mock("next-sanity", () => ({
  createClient: () => ({ fetch: (...args: unknown[]) => mockSanityFetch(...args) }),
}));

jest.mock("@sanity/image-url", () => ({
  createImageUrlBuilder: () => ({ image: jest.fn().mockReturnValue({ url: () => "https://img" }) }),
}));

import { client } from "@/lib/sanity";

beforeEach(() => {
  mockSanityFetch.mockReset();
});

it("resolves first-try without a retry", async () => {
  mockSanityFetch.mockResolvedValueOnce(["post"]);
  await expect(client.fetch("*[_type=='post']")).resolves.toEqual(["post"]);
  expect(mockSanityFetch).toHaveBeenCalledTimes(1);
});

it("retries once after a network error (no statusCode) and succeeds", async () => {
  mockSanityFetch
    .mockRejectedValueOnce(new Error("fetch failed"))
    .mockResolvedValueOnce(["post"]);
  await expect(client.fetch("*[_type=='post']")).resolves.toEqual(["post"]);
  expect(mockSanityFetch).toHaveBeenCalledTimes(2);
});

it("retries once on a 5xx ServerError", async () => {
  mockSanityFetch
    .mockRejectedValueOnce(Object.assign(new Error("Internal Server Error"), { statusCode: 503 }))
    .mockResolvedValueOnce(["post"]);
  await expect(client.fetch("*[_type=='post']")).resolves.toEqual(["post"]);
  expect(mockSanityFetch).toHaveBeenCalledTimes(2);
});

it("does NOT retry a deterministic 4xx ClientError", async () => {
  mockSanityFetch.mockRejectedValue(Object.assign(new Error("bad GROQ"), { statusCode: 400 }));
  await expect(client.fetch("*[broken")).rejects.toThrow("bad GROQ");
  expect(mockSanityFetch).toHaveBeenCalledTimes(1);
});

it("recognizes a statusCode nested on err.response", async () => {
  mockSanityFetch.mockRejectedValue(Object.assign(new Error("not found"), { response: { statusCode: 404 } }));
  await expect(client.fetch("*[_type=='post']")).rejects.toThrow("not found");
  expect(mockSanityFetch).toHaveBeenCalledTimes(1);
});

it("still throws after both attempts fail (notFound() contract preserved)", async () => {
  mockSanityFetch.mockRejectedValue(new Error("fetch failed"));
  await expect(client.fetch("*[_type=='post']")).rejects.toThrow("fetch failed");
  expect(mockSanityFetch).toHaveBeenCalledTimes(2);
});

it("exports a callable fetch (no prototype-dropping spread)", () => {
  expect(typeof client.fetch).toBe("function");
});
