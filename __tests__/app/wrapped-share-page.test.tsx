/**
 * /wrapped/share/[token] — public page token handling.
 *
 *   unknown/revoked token (helper → null) → notFound() (404)
 *   valid token → renders (element returned) + anonymous view analytics
 *   generateMetadata: noindex ALWAYS; og title from the snapshot year for a
 *   valid token, "Wrapped Not Found" otherwise
 */

import { createMockEnv } from "../../__mocks__/cfEnvMock";

const env = createMockEnv();
jest.mock("@/lib/cf-context", () => ({
  getEnv:      () => env,
  getEnvAsync: () => Promise.resolve(env),
}));

const mockLoad = jest.fn();
jest.mock("@/lib/mutations", () => ({
  loadPublicWrappedSnapshot: (...args: unknown[]) => mockLoad(...args),
}));

const mockTrack = jest.fn();
jest.mock("@/lib/analytics/track", () => ({
  track: (...args: unknown[]) => mockTrack(...args),
}));

const NOT_FOUND = new Error("NEXT_NOT_FOUND_SENTINEL");
jest.mock("next/navigation", () => ({
  notFound: () => {
    throw NOT_FOUND;
  },
}));

import PublicWrappedSharePage, { generateMetadata } from "@/app/wrapped/share/[token]/page";

const TOKEN = "a".repeat(64);
const SNAPSHOT = {
  year:                2026,
  monthsActive:        11,
  transactionCount:    1543,
  savingsRatePct:      30,
  goalsCompletedCount: 2,
  winsCelebrated:      12,
  paidDownDebt:        true,
  netWorthGrew:        true,
  methodLabel:         "Envelopes",
  superlatives:        ["Showed up all 12 months"],
};

beforeEach(() => {
  jest.clearAllMocks();
  mockLoad.mockResolvedValue(SNAPSHOT);
});

describe("PublicWrappedSharePage", () => {
  it("404s (notFound) for an unknown or revoked token", async () => {
    mockLoad.mockResolvedValue(null);
    await expect(
      PublicWrappedSharePage({ params: Promise.resolve({ token: TOKEN }) }),
    ).rejects.toThrow(NOT_FOUND);
    expect(mockTrack).not.toHaveBeenCalled();
  });

  it("renders for a valid token and fires the anonymous view event", async () => {
    const el = await PublicWrappedSharePage({ params: Promise.resolve({ token: TOKEN }) });
    expect(el).toBeTruthy();
    expect(mockLoad).toHaveBeenCalledWith(env, TOKEN);
    expect(mockTrack).toHaveBeenCalledWith(
      env,
      "wrapped_share_viewed",
      // Anonymous — no userId; metadata carries only the year.
      { metadata: { year: "2026" } },
    );
  });
});

describe("generateMetadata", () => {
  it("is noindex with the year-framed og title for a valid token", async () => {
    const meta = await generateMetadata({ params: Promise.resolve({ token: TOKEN }) });
    expect(meta.robots).toEqual({ index: false, follow: false });
    expect(meta.openGraph?.title).toBe("My 2026 money wins");
    // Least-sensitive stat only — a count, never a dollar figure.
    expect(String(meta.description)).toContain("11 months");
    expect(String(meta.description)).not.toMatch(/\$/);
  });

  it("degrades to a not-found title (still noindex) for an unknown token", async () => {
    mockLoad.mockResolvedValue(null);
    const meta = await generateMetadata({ params: Promise.resolve({ token: TOKEN }) });
    expect(meta.title).toBe("Wrapped Not Found");
    expect(meta.robots).toEqual({ index: false, follow: false });
  });
});
