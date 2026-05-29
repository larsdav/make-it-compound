/**
 * POST /api/chat/financial — unit tests
 *
 * Covers:
 *   - 401 when unauthenticated
 *   - 400 when question is missing or empty
 *   - 429 when rate-limited
 *   - 200 happy path returns answer + intent
 *   - KV cache hit returns cached payload without calling answerFinancialQuestion
 *   - KV cache write on stable (non-relative) question
 *   - Time-relative questions skip the KV cache read AND write
 *   - "unknown" intent answer is not written to KV
 *   - 500 when answerFinancialQuestion returns null
 */

import { NextRequest } from "next/server";
import { createMockEnv } from "../../../../__mocks__/cfEnvMock";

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

// Mock the core lib so the route test doesn't depend on AI / D1 internals.
const mockAnswer = jest.fn();
jest.mock("@/lib/ai/financial-qa", () => ({
  answerFinancialQuestion: (...args: unknown[]) => mockAnswer(...args),
}));

// sha256Hex is used to build the cache key — return a deterministic stub.
jest.mock("@/lib/crypto", () => ({
  sha256Hex: jest.fn().mockResolvedValue("deadbeef1234"),
}));

const USER_ID = "aaaa-bbbb-cccc-dddd";

function makeReq(body: unknown) {
  return new NextRequest("http://localhost/api/chat/financial", {
    method:  "POST",
    headers: { "Content-Type": "application/json" },
    body:    JSON.stringify(body),
  });
}

// SKIPPED: the /api/chat/financial route is intentionally disabled (the POST
// handler returns 404; the real implementation is preserved as `_POST`). These
// tests exercise `_POST` behavior — re-enable this suite when the route is
// re-enabled (see app/api/chat/financial/route.ts).
describe.skip("POST /api/chat/financial (route disabled)", () => {
beforeEach(() => {
  jest.clearAllMocks();
  mockGetUser.mockResolvedValue({ data: { user: { id: USER_ID, email: "u@test.com" } } });
  mockAnswer.mockResolvedValue({ answer: "You spent $320 on Dining.", intent: "spending_by_category" });
  env.KV_CACHE.get.mockResolvedValue(null);
  env.KV_CACHE.put.mockResolvedValue(undefined);
});

// ── auth ──────────────────────────────────────────────────────────────────────

it("returns 401 when unauthenticated", async () => {
  mockGetUser.mockResolvedValue({ data: { user: null } });
  const { POST } = await import("@/app/api/chat/financial/route");
  const res = await POST(makeReq({ question: "What are my top expenses?" }));
  expect(res.status).toBe(401);
});

// ── validation ────────────────────────────────────────────────────────────────

it("returns 400 when question is missing", async () => {
  const { POST } = await import("@/app/api/chat/financial/route");
  const res = await POST(makeReq({}));
  expect(res.status).toBe(400);
});

it("returns 400 when question is an empty string", async () => {
  const { POST } = await import("@/app/api/chat/financial/route");
  const res = await POST(makeReq({ question: "   " }));
  expect(res.status).toBe(400);
});

it("returns 400 when body is invalid JSON", async () => {
  const { POST } = await import("@/app/api/chat/financial/route");
  const req = new NextRequest("http://localhost/api/chat/financial", {
    method:  "POST",
    headers: { "Content-Type": "application/json" },
    body:    "not-json",
  });
  const res = await POST(req);
  expect(res.status).toBe(400);
});

// ── happy path ────────────────────────────────────────────────────────────────

it("returns 200 with answer and intent on happy path", async () => {
  const { POST } = await import("@/app/api/chat/financial/route");
  const res  = await POST(makeReq({ question: "How much on dining last month?" }));
  expect(res.status).toBe(200);
  const body = await res.json() as { answer: string; intent: string };
  expect(body.answer).toBe("You spent $320 on Dining.");
  expect(body.intent).toBe("spending_by_category");
});

it("calls answerFinancialQuestion with the user id from session (not from body)", async () => {
  const { POST } = await import("@/app/api/chat/financial/route");
  await POST(makeReq({ question: "Top expenses?", userId: "injected-malicious-id" }));
  expect(mockAnswer).toHaveBeenCalledWith(
    expect.any(String),
    USER_ID,        // must be the session user id
    expect.anything(),
  );
});

// ── KV cache ──────────────────────────────────────────────────────────────────

it("returns cached payload without calling answerFinancialQuestion on cache hit", async () => {
  const cached = { answer: "Cached answer.", intent: "top_spending_categories" };
  env.KV_CACHE.get.mockResolvedValue(JSON.stringify(cached));

  const { POST } = await import("@/app/api/chat/financial/route");
  const res  = await POST(makeReq({ question: "Top expenses last month?" }));
  expect(res.status).toBe(200);
  const body = await res.json() as { answer: string };
  expect(body.answer).toBe("Cached answer.");
  expect(mockAnswer).not.toHaveBeenCalled();
});

it("writes answer to KV on stable (non-relative) question", async () => {
  const { POST } = await import("@/app/api/chat/financial/route");
  await POST(makeReq({ question: "How much on dining last month?" }));
  expect(env.KV_CACHE.put).toHaveBeenCalledWith(
    expect.stringContaining("financial-qa:"),
    expect.any(String),
    expect.objectContaining({ expirationTtl: expect.any(Number) }),
  );
});

it("skips KV read and write for time-relative questions", async () => {
  const { POST } = await import("@/app/api/chat/financial/route");
  await POST(makeReq({ question: "What did I spend today?" }));
  expect(env.KV_CACHE.get).not.toHaveBeenCalled();
  expect(env.KV_CACHE.put).not.toHaveBeenCalled();
});

it("does not write KV for unknown intent", async () => {
  mockAnswer.mockResolvedValue({
    answer: "I can answer questions about your spending…",
    intent: "unknown",
  });
  const { POST } = await import("@/app/api/chat/financial/route");
  await POST(makeReq({ question: "Tell me a joke" }));
  expect(env.KV_CACHE.put).not.toHaveBeenCalled();
});

// ── AI failure ────────────────────────────────────────────────────────────────

it("returns 500 when answerFinancialQuestion returns null", async () => {
  mockAnswer.mockResolvedValue(null);
  const { POST } = await import("@/app/api/chat/financial/route");
  const res = await POST(makeReq({ question: "Top expenses?" }));
  expect(res.status).toBe(500);
});
});
