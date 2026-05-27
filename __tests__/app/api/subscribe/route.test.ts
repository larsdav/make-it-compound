import { NextRequest } from "next/server";
import fetchMock from "jest-fetch-mock";

// Module factory must be defined before import
jest.mock("next/server", () => ({
  NextRequest: jest.requireActual("next/server").NextRequest,
  NextResponse: {
    json: (data: unknown, init?: ResponseInit) => ({
      json: async () => data,
      status: init?.status ?? 200,
      data,
    }),
  },
}));

describe("POST /api/subscribe", () => {
  const originalEnv = process.env;

  beforeEach(() => {
    jest.resetModules();
    process.env = {
      ...originalEnv,
      CONVERTKIT_API_KEY:                  "test-api-key",
      CONVERTKIT_TAG_ID_AUDIENCE_COACH:    "111111",
      CONVERTKIT_TAG_ID_AUDIENCE_CONSUMER: "222222",
    };
    fetchMock.resetMocks();
  });

  afterAll(() => {
    process.env = originalEnv;
  });

  async function callRoute(body: unknown) {
    const { POST } = await import("@/app/api/subscribe/route");
    const req = new NextRequest("http://localhost/api/subscribe", {
      method: "POST",
      body: JSON.stringify(body),
      headers: { "Content-Type": "application/json" },
    });
    return POST(req);
  }

  it("returns 400 for missing email", async () => {
    const res = await callRoute({ audience: "consumer" });
    expect(res.status).toBe(400);
  });

  it("returns 400 for invalid email format", async () => {
    const res = await callRoute({ email: "not-an-email", audience: "consumer" });
    expect(res.status).toBe(400);
  });

  it("returns 400 for missing audience", async () => {
    const res = await callRoute({ email: "test@example.com" });
    expect(res.status).toBe(400);
  });

  it("returns 400 for invalid audience value", async () => {
    const res = await callRoute({ email: "test@example.com", audience: "admin" });
    expect(res.status).toBe(400);
  });

  it("returns 400 for malformed JSON", async () => {
    const { POST } = await import("@/app/api/subscribe/route");
    const req = new NextRequest("http://localhost/api/subscribe", {
      method: "POST",
      body: "not json",
      headers: { "Content-Type": "application/json" },
    });
    const res = await POST(req);
    expect(res.status).toBe(400);
  });

  it("returns 503 when ConvertKit API key is missing", async () => {
    delete process.env.CONVERTKIT_API_KEY;
    const res = await callRoute({ email: "test@example.com", audience: "consumer" });
    expect(res.status).toBe(503);
  });

  it("returns 503 when audience tag ID is missing", async () => {
    delete process.env.CONVERTKIT_TAG_ID_AUDIENCE_CONSUMER;
    const res = await callRoute({ email: "test@example.com", audience: "consumer" });
    expect(res.status).toBe(503);
  });

  it("calls the consumer tag endpoint for audience=consumer", async () => {
    fetchMock.mockResponseOnce(JSON.stringify({ subscription: {} }), { status: 200 });
    await callRoute({ email: "test@example.com", audience: "consumer" });
    expect(fetchMock.mock.calls[0][0]).toContain("/tags/222222/subscribe");
  });

  it("calls the coach tag endpoint for audience=coach", async () => {
    fetchMock.mockResponseOnce(JSON.stringify({ subscription: {} }), { status: 200 });
    await callRoute({ email: "coach@example.com", audience: "coach" });
    expect(fetchMock.mock.calls[0][0]).toContain("/tags/111111/subscribe");
  });

  it("returns 200 on successful consumer subscription", async () => {
    fetchMock.mockResponseOnce(JSON.stringify({ subscription: {} }), { status: 200 });
    const res = await callRoute({ email: "test@example.com", firstName: "Jane", audience: "consumer" });
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.success).toBe(true);
  });

  it("returns 200 on successful coach subscription", async () => {
    fetchMock.mockResponseOnce(JSON.stringify({ subscription: {} }), { status: 200 });
    const res = await callRoute({ email: "coach@example.com", audience: "coach", signupSource: "blog" });
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.success).toBe(true);
  });

  it("returns 502 when ConvertKit API fails", async () => {
    fetchMock.mockResponseOnce("error", { status: 400 });
    const res = await callRoute({ email: "test@example.com", audience: "consumer" });
    expect(res.status).toBe(502);
  });

  it("accepts valid email with firstName and signupSource", async () => {
    fetchMock.mockResponseOnce(JSON.stringify({}), { status: 200 });
    const res = await callRoute({ email: "user@domain.co.uk", firstName: "David", audience: "consumer", signupSource: "facebook_group" });
    expect(res.status).toBe(200);
  });
});
