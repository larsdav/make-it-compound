describe("constants", () => {
  const originalEnv = process.env;

  beforeEach(() => {
    jest.resetModules();
    process.env = { ...originalEnv };
  });

  afterAll(() => {
    process.env = originalEnv;
  });

  it("SITE_URL falls back to makeitcompound.com when env var not set", async () => {
    delete process.env.NEXT_PUBLIC_SITE_URL;
    const { SITE_URL } = await import("@/lib/constants");
    expect(SITE_URL).toBe("https://makeitcompound.com");
  });

  it("SITE_URL uses env var when set", async () => {
    process.env.NEXT_PUBLIC_SITE_URL = "https://custom.example.com";
    const { SITE_URL } = await import("@/lib/constants");
    expect(SITE_URL).toBe("https://custom.example.com");
  });

  it("SITE_NAME is Make It Compound", async () => {
    const { SITE_NAME } = await import("@/lib/constants");
    expect(SITE_NAME).toBe("Make It Compound");
  });

  it("NAV_LINKS contains expected routes", async () => {
    const { NAV_LINKS } = await import("@/lib/constants");
    const hrefs = NAV_LINKS.map((l) => l.href);
    expect(hrefs).toContain("/about");
    expect(hrefs).toContain("/blog");
    expect(hrefs).toContain("/work-with-me");
  });

  it("EXTERNAL_LINKS.calendly defaults to # when env var not set", async () => {
    delete process.env.NEXT_PUBLIC_CALENDLY_URL;
    const { EXTERNAL_LINKS } = await import("@/lib/constants");
    expect(EXTERNAL_LINKS.calendly).toBe("#");
  });

  it("BRAND_COLORS has expected green", async () => {
    const { BRAND_COLORS } = await import("@/lib/constants");
    expect(BRAND_COLORS.green).toBe("#085041");
  });
});
