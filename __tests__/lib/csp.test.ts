import { buildCsp } from "@/lib/csp";

describe("buildCsp", () => {
  it("adds the per-request nonce to script-src as the trust root under strict-dynamic", () => {
    const csp = buildCsp("abc123");
    const scriptSrc = csp
      .split(";")
      .map((d) => d.trim())
      .find((d) => d.startsWith("script-src "));
    expect(scriptSrc).toBeDefined();
    // Nonce present, before strict-dynamic, alongside it (not instead of it).
    expect(scriptSrc).toContain("'nonce-abc123'");
    expect(scriptSrc).toContain("'strict-dynamic'");
    expect(scriptSrc!.indexOf("'nonce-abc123'")).toBeLessThan(
      scriptSrc!.indexOf("'strict-dynamic'"),
    );
  });

  it("never includes 'unsafe-inline' in script-src", () => {
    const csp = buildCsp("abc123");
    const scriptSrc = csp
      .split(";")
      .map((d) => d.trim())
      .find((d) => d.startsWith("script-src "))!;
    expect(scriptSrc).not.toContain("'unsafe-inline'");
  });

  it("omits the nonce token when no nonce is supplied", () => {
    const csp = buildCsp();
    expect(csp).not.toContain("'nonce-");
  });
});
