/**
 * PUT /api/tax-inputs
 */

import { NextRequest } from "next/server";
import { createMockEnv } from "../../../__mocks__/cfEnvMock";

const env = createMockEnv();
jest.mock("@/lib/cf-context", () => ({
  getEnv:      () => env,
  getEnvAsync: () => Promise.resolve(env),
}));

const mockGetApiUser = jest.fn();
jest.mock("@/lib/auth/api-user", () => ({
  getApiUser: () => mockGetApiUser(),
}));

jest.mock("@/lib/tax/inputs", () => ({
  upsertTaxInputs: jest.fn().mockResolvedValue(undefined),
  FILING_STATUSES: ["single", "married_filing_jointly", "married_filing_separately", "head_of_household"],
}));

import { PUT } from "@/app/api/tax-inputs/route";
import { upsertTaxInputs } from "@/lib/tax/inputs";

const USER_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

function makeReq(body: unknown) {
  return new NextRequest("http://localhost/api/tax-inputs", {
    method: "PUT",
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  mockGetApiUser.mockResolvedValue({ id: USER_A, email: "a@test.com" });
});

describe("PUT /api/tax-inputs", () => {
  it("401 when unauthenticated", async () => {
    mockGetApiUser.mockResolvedValue(null);
    const res = await PUT(makeReq({ taxYear: 2025 }));
    expect(res.status).toBe(401);
  });

  it("400 when taxYear is missing", async () => {
    const res = await PUT(makeReq({ agiCents: 100_000 }));
    expect(res.status).toBe(400);
    const body = await res.json() as { error: string };
    expect(body).toHaveProperty("error");
  });

  it("400 when taxYear is below minimum (< 2000)", async () => {
    const res = await PUT(makeReq({ taxYear: 1999 }));
    expect(res.status).toBe(400);
  });

  it("400 when taxYear is above maximum (> 2100)", async () => {
    const res = await PUT(makeReq({ taxYear: 2101 }));
    expect(res.status).toBe(400);
  });

  it("400 for invalid filing status", async () => {
    const res = await PUT(makeReq({ taxYear: 2025, filingStatus: "invalid_status" }));
    expect(res.status).toBe(400);
  });

  it("400 when body is not valid JSON", async () => {
    const res = await PUT(new NextRequest("http://localhost/api/tax-inputs", {
      method: "PUT",
      body: "not-json",
      headers: { "Content-Type": "application/json" },
    }));
    expect(res.status).toBe(400);
  });

  it("200 on valid upsert with minimal payload (just taxYear)", async () => {
    const res = await PUT(makeReq({ taxYear: 2025 }));
    expect(res.status).toBe(200);
    expect(upsertTaxInputs).toHaveBeenCalledWith(USER_A, 2025, expect.any(Object), env);
  });

  it("200 with filing status and dollar amount fields", async () => {
    const res = await PUT(makeReq({
      taxYear:      2025,
      filingStatus: "single",
      agiCents:     95000,
    }));
    expect(res.status).toBe(200);
    expect(upsertTaxInputs).toHaveBeenCalledWith(
      USER_A,
      2025,
      expect.objectContaining({ filingStatus: "single", agiCents: 9_500_000 }),
      env,
    );
  });

  it("coerces dollar string '12,345.67' to cents integer 1234567", async () => {
    await PUT(makeReq({ taxYear: 2025, agiCents: "12,345.67" }));
    expect(upsertTaxInputs).toHaveBeenCalledWith(
      USER_A,
      2025,
      expect.objectContaining({ agiCents: 1_234_567 }),
      env,
    );
  });

  it("passes null through to clear a field", async () => {
    await PUT(makeReq({ taxYear: 2025, mortgageInterest1098Cents: null }));
    expect(upsertTaxInputs).toHaveBeenCalledWith(
      USER_A,
      2025,
      expect.objectContaining({ mortgageInterest1098Cents: null }),
      env,
    );
  });
});
