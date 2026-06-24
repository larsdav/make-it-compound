/**
 * GET /api/reports/monthly (list) + /api/reports/monthly/[month]/pdf (download)
 *
 *   1. List: 401 unauth; 200 returns newest-first items with `hasPdf` set from
 *      the sibling .pdf presence in R2
 *   2. PDF: 404 on invalid month (pre-auth); 401 unauth; 404 when no PDF in R2;
 *      200 + application/pdf + attachment disposition when present
 */

import { NextRequest } from "next/server";
import { createMockEnv } from "../../../__mocks__/cfEnvMock";

const env = createMockEnv();
jest.mock("@/lib/cf-context", () => ({
  getEnv:      () => env,
  getEnvAsync: () => Promise.resolve(env),
}));

const mockGetUser = jest.fn();
jest.mock("@/lib/auth/server", () => ({
  createClient: jest.fn().mockResolvedValue({
    auth: { getUser: mockGetUser },
  }),
}));

// PDF download is Compound Plus-gated. Default to Plus so the PDF-behavior
// tests exercise the real render/serve path; the gate itself is covered by its
// own case below.
const mockIsPlusTier = jest.fn().mockResolvedValue(true);
jest.mock("@/lib/billing/tier", () => ({
  isPlusTier: (...a: unknown[]) => mockIsPlusTier(...a),
  PLUS_REQUIRED_CODE: "plus_required",
}));

const importListGET = async () => (await import("@/app/api/reports/monthly/route")).GET;
const importPdfGET  = async () => (await import("@/app/api/reports/monthly/[month]/pdf/route")).GET;

const USER = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

function reportFor(month: string) {
  return {
    month,
    label:            "May 2026",
    headline:         "Solid month.",
    totalIncomeCents: 800000,
    totalSpentCents:  520000,
    totalSavedCents:  280000,
    safeToSpendCents: 150000,
    topCategories:    [],
    biggestWin:       null,
    goalProgress:     [],
    healthScore:      80,
    prevHealthScore:  null,
    coachInsight:     null,
    nextMonthPreview: "Keep going.",
    generatedAt:      "2026-06-01T07:00:00.000Z",
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  mockGetUser.mockResolvedValue({ data: { user: { id: USER, email: "a@test.com" } } });
});

describe("GET /api/reports/monthly (list)", () => {
  it("401 when unauthenticated", async () => {
    mockGetUser.mockResolvedValue({ data: { user: null } });
    const listGET = await importListGET();
    const res = await listGET(new NextRequest("https://x/api/reports/monthly"));
    expect(res.status).toBe(401);
  });

  it("returns newest-first items with hasPdf derived from sibling .pdf keys", async () => {
    env.R2.list.mockResolvedValue({
      objects: [
        { key: `reports/${USER}/2026-04.json` },
        { key: `reports/${USER}/2026-05.json` },
        { key: `reports/${USER}/2026-05.pdf` }, // only May has a PDF
      ],
    });
    env.R2.get.mockImplementation((key: string) => {
      const month = key.match(/(\d{4}-\d{2})\.json$/)?.[1];
      return Promise.resolve(month ? { json: async () => reportFor(month) } : null);
    });

    const listGET = await importListGET();
    const res = await listGET(new NextRequest("https://x/api/reports/monthly"));
    expect(res.status).toBe(200);
    const body = await res.json() as { reports: Array<{ month: string; hasPdf: boolean }> };
    expect(body.reports.map((r) => r.month)).toEqual(["2026-05", "2026-04"]);
    expect(body.reports[0]?.hasPdf).toBe(true);
    expect(body.reports[1]?.hasPdf).toBe(false);
  });
});

describe("GET /api/reports/monthly/[month]/pdf", () => {
  async function call(month: string) {
    const pdfGET = await importPdfGET();
    return pdfGET(new NextRequest(`https://x/api/reports/monthly/${month}/pdf`), {
      params: Promise.resolve({ month }),
    });
  }

  it("404 on a malformed month (before auth)", async () => {
    const res = await call("nope");
    expect(res.status).toBe(404);
  });

  it("401 when unauthenticated", async () => {
    mockGetUser.mockResolvedValue({ data: { user: null } });
    const res = await call("2026-05");
    expect(res.status).toBe(401);
  });

  it("404 when no PDF exists for that month", async () => {
    env.R2.get.mockResolvedValue(null);
    const res = await call("2026-05");
    expect(res.status).toBe(404);
  });

  it("200 + application/pdf + attachment when the PDF exists", async () => {
    env.R2.get.mockResolvedValue({ body: "PDF-BYTES" });
    const res = await call("2026-05");
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("application/pdf");
    expect(res.headers.get("Content-Disposition")).toContain("make-it-compound-2026-05.pdf");
  });

  it("402 plus_required for a base-tier user (Plus gate)", async () => {
    mockIsPlusTier.mockResolvedValueOnce(false);
    env.R2.get.mockResolvedValue({ body: "PDF-BYTES" });
    const res = await call("2026-05");
    expect(res.status).toBe(402);
    expect((await res.json() as { code: string }).code).toBe("plus_required");
  });
});
