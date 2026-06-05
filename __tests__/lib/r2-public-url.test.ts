import { r2Url } from "@/lib/r2-public-url";

const origBaseUrl = process.env.NEXT_PUBLIC_R2_PUBLIC_URL;

afterEach(() => {
  if (origBaseUrl === undefined) delete process.env.NEXT_PUBLIC_R2_PUBLIC_URL;
  else process.env.NEXT_PUBLIC_R2_PUBLIC_URL = origBaseUrl;
});

describe("r2Url", () => {
  it("returns /<base>/<key> when NEXT_PUBLIC_R2_PUBLIC_URL is set", () => {
    process.env.NEXT_PUBLIC_R2_PUBLIC_URL = "https://assets.makeitcompound.com";
    expect(r2Url("avatars/user-123.png")).toBe("https://assets.makeitcompound.com/avatars/user-123.png");
  });

  it("falls back to /api/r2/<key> when env var is not set", () => {
    delete process.env.NEXT_PUBLIC_R2_PUBLIC_URL;
    expect(r2Url("avatars/user-123.png")).toBe("/api/r2/avatars/user-123.png");
  });

  it("handles nested key paths", () => {
    process.env.NEXT_PUBLIC_R2_PUBLIC_URL = "https://dev-assets.makeitcompound.com";
    expect(r2Url("reports/2026/user-abc/monthly.pdf")).toBe(
      "https://dev-assets.makeitcompound.com/reports/2026/user-abc/monthly.pdf",
    );
  });

  it("does not double-slash when key starts without a slash", () => {
    process.env.NEXT_PUBLIC_R2_PUBLIC_URL = "https://assets.makeitcompound.com";
    const url = r2Url("logo.png");
    expect(url).not.toContain("//logo.png");
    expect(url).toBe("https://assets.makeitcompound.com/logo.png");
  });
});
