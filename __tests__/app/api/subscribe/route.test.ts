import { NextRequest } from "next/server";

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

// No KV / ANALYTICS bindings in jest → the route falls back to the in-memory
// rate limiter and a no-op analytics write. Turnstile verification also skips
// in tests (no TURNSTILE_SECRET_KEY + not production → verifyTurnstileToken
// resolves { ok: true, skipped: true }), so no captchaToken is required here.
// `mockEnv` is mutable so individual tests can attach bindings (DB_AUDIT for
// the coach-nurture enrollment write).
let mockEnv: Record<string, unknown> = {};
jest.mock("@/lib/cf-context", () => ({
  getEnvAsync: async () => mockEnv,
}));

// The route delegates the actual Resend write to lib/marketing/audience —
// mock it so we test the route's request validation + result→status mapping
// without hitting Resend. (2026-06-23: migrated off ConvertKit onto Resend.)
const subscribeToNewsletter = jest.fn();
jest.mock("@/lib/marketing/audience", () => ({
  subscribeToNewsletter: (...args: unknown[]) => subscribeToNewsletter(...args),
}));

// Coach-toolkit captures additionally upsert a nurture enrollment (best-effort).
const enrollCoachNurtureLead = jest.fn();
jest.mock("@/lib/marketing/nurture", () => ({
  enrollCoachNurtureLead: (...args: unknown[]) => enrollCoachNurtureLead(...args),
}));

describe("POST /api/subscribe", () => {
  beforeEach(() => {
    jest.resetModules();
    subscribeToNewsletter.mockReset();
    subscribeToNewsletter.mockResolvedValue("ok");
    enrollCoachNurtureLead.mockReset();
    enrollCoachNurtureLead.mockResolvedValue("enrolled");
    mockEnv = {};
  });

  async function callRoute(body: unknown) {
    const { POST } = (await import("@/app/api/subscribe/route")) as unknown as {
      POST: (req: NextRequest) => Promise<{ status: number; json: () => Promise<unknown> }>;
    };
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
    expect(subscribeToNewsletter).not.toHaveBeenCalled();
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
    const { POST } = (await import("@/app/api/subscribe/route")) as unknown as {
      POST: (req: NextRequest) => Promise<{ status: number; json: () => Promise<unknown> }>;
    };
    const req = new NextRequest("http://localhost/api/subscribe", {
      method: "POST",
      body: "not json",
      headers: { "Content-Type": "application/json" },
    });
    const res = await POST(req);
    expect(res.status).toBe(400);
  });

  it("returns 503 when the marketing audience is unconfigured", async () => {
    subscribeToNewsletter.mockResolvedValue("unconfigured");
    const res = await callRoute({ email: "test@example.com", audience: "consumer" });
    expect(res.status).toBe(503);
  });

  it("returns 502 when the Resend write errors", async () => {
    subscribeToNewsletter.mockResolvedValue("error");
    const res = await callRoute({ email: "test@example.com", audience: "consumer" });
    expect(res.status).toBe(502);
  });

  it.each(["ok", "suppressed"] as const)(
    "returns 200 when the subscribe result is %s",
    async (result) => {
      subscribeToNewsletter.mockResolvedValue(result);
      const res = await callRoute({ email: "test@example.com", audience: "consumer" });
      expect(res.status).toBe(200);
      const data = (await res.json()) as { success: boolean };
      expect(data.success).toBe(true);
    },
  );

  it("forwards email, audience, firstName and source to the subscribe helper", async () => {
    await callRoute({
      email: "coach@example.com",
      audience: "coach",
      firstName: "Jane",
      signupSource: "blog",
    });
    expect(subscribeToNewsletter).toHaveBeenCalledWith({
      email: "coach@example.com",
      audience: "coach",
      firstName: "Jane",
      source: "blog",
    });
  });

  describe("coach-nurture enrollment (signupSource=coach-toolkit)", () => {
    const fakeDb = { prepare: jest.fn() };

    it("upserts an enrollment after a successful capture", async () => {
      mockEnv = { DB_AUDIT: fakeDb };
      const res = await callRoute({
        email: "coach@example.com",
        audience: "coach",
        firstName: "Jane",
        signupSource: "coach-toolkit",
      });
      expect(res.status).toBe(200);
      expect(enrollCoachNurtureLead).toHaveBeenCalledWith(fakeDb, {
        email: "coach@example.com",
        firstName: "Jane",
      });
    });

    it("does not enroll other signup sources", async () => {
      mockEnv = { DB_AUDIT: fakeDb };
      await callRoute({ email: "x@example.com", audience: "coach", signupSource: "blog" });
      await callRoute({ email: "y@example.com", audience: "consumer" });
      expect(enrollCoachNurtureLead).not.toHaveBeenCalled();
    });

    it("does not enroll when the Resend capture failed (502 path)", async () => {
      mockEnv = { DB_AUDIT: fakeDb };
      subscribeToNewsletter.mockResolvedValue("error");
      const res = await callRoute({
        email: "coach@example.com",
        audience: "coach",
        signupSource: "coach-toolkit",
      });
      expect(res.status).toBe(502);
      expect(enrollCoachNurtureLead).not.toHaveBeenCalled();
    });

    it("is best-effort — an enrollment failure never fails the capture", async () => {
      mockEnv = { DB_AUDIT: fakeDb };
      enrollCoachNurtureLead.mockRejectedValue(new Error("D1 down"));
      const res = await callRoute({
        email: "coach@example.com",
        audience: "coach",
        signupSource: "coach-toolkit",
      });
      expect(res.status).toBe(200);
      const data = (await res.json()) as { success: boolean };
      expect(data.success).toBe(true);
    });

    it("skips (still 200) when the DB_AUDIT binding is absent", async () => {
      mockEnv = {};
      const res = await callRoute({
        email: "coach@example.com",
        audience: "coach",
        signupSource: "coach-toolkit",
      });
      expect(res.status).toBe(200);
      expect(enrollCoachNurtureLead).not.toHaveBeenCalled();
    });
  });
});
