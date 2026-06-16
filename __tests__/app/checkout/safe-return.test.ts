/**
 * Open-redirect guard for the public /checkout landing page. `return` is a
 * query param fed into window.location.href, so safeReturnPath must reject
 * anything that could resolve to a cross-origin destination.
 */

import { safeReturnPath } from "@/app/checkout/safe-return";

describe("safeReturnPath", () => {
  it("keeps a root-relative path", () => {
    expect(safeReturnPath("/app/settings/billing")).toBe("/app/settings/billing");
    expect(safeReturnPath("/app?welcome=1#top")).toBe("/app?welcome=1#top");
  });

  it("falls back to /app for empty / missing input", () => {
    expect(safeReturnPath(undefined)).toBe("/app");
    expect(safeReturnPath(null)).toBe("/app");
    expect(safeReturnPath("")).toBe("/app");
  });

  it("rejects absolute URLs", () => {
    expect(safeReturnPath("https://evil.com")).toBe("/app");
    expect(safeReturnPath("http://evil.com/path")).toBe("/app");
    expect(safeReturnPath("HTTPS://Evil.com")).toBe("/app");
    expect(safeReturnPath("javascript:alert(1)")).toBe("/app");
  });

  it("rejects protocol-relative and backslash tricks browsers normalise cross-origin", () => {
    expect(safeReturnPath("//evil.com")).toBe("/app");
    expect(safeReturnPath("/\\evil.com")).toBe("/app");
  });

  it("rejects bare paths missing the leading slash", () => {
    expect(safeReturnPath("evil.com")).toBe("/app");
    expect(safeReturnPath("app/settings")).toBe("/app");
  });
});
