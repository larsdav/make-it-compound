import { NextRequest } from "next/server";

const mockExchangeCodeForSession = jest.fn();

jest.mock("@/lib/supabase/server", () => ({
  createClient: jest.fn().mockResolvedValue({
    auth: {
      exchangeCodeForSession: mockExchangeCodeForSession,
    },
  }),
}));

jest.mock("next/server", () => {
  const actual = jest.requireActual("next/server");
  return {
    ...actual,
    NextResponse: {
      redirect: (url: URL | string) => ({
        status: 302,
        headers: { location: url.toString() },
        url: url.toString(),
      }),
    },
  };
});

describe("GET /auth/callback", () => {
  beforeEach(() => {
    jest.resetModules();
    mockExchangeCodeForSession.mockResolvedValue({ data: {}, error: null });
  });

  async function callRoute(params: Record<string, string>) {
    const { GET } = await import("@/app/auth/callback/route");
    const url = new URL("http://localhost/auth/callback");
    Object.entries(params).forEach(([k, v]) => url.searchParams.set(k, v));
    return GET(new NextRequest(url));
  }

  it("redirects to sign-in with error=missing_code when no code param", async () => {
    const res = await callRoute({});
    expect(res.url).toContain("/auth/sign-in");
    expect(res.url).toContain("error=missing_code");
  });

  it("redirects to /app on successful code exchange", async () => {
    const res = await callRoute({ code: "valid-code" });
    expect(res.url).toContain("/app");
    expect(res.url).not.toContain("error=");
  });

  it("redirects to next param path after success", async () => {
    const res = await callRoute({ code: "valid-code", next: "/app/budget" });
    expect(res.url).toContain("/app/budget");
  });

  it("redirects to sign-in with error when exchange fails", async () => {
    mockExchangeCodeForSession.mockResolvedValueOnce({
      data: {},
      error: { message: "Invalid token" },
    });
    const res = await callRoute({ code: "bad-code" });
    expect(res.url).toContain("/auth/sign-in");
    expect(res.url).toContain("error=");
  });
});
