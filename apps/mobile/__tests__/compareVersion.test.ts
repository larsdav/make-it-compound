import { compareVersion } from "@/util/compareVersion";

describe("compareVersion", () => {
  it("returns 0 for equal versions", () => {
    expect(compareVersion("1.2.3", "1.2.3")).toBe(0);
  });
  it("returns -1 when left is older", () => {
    expect(compareVersion("1.2.3", "1.2.4")).toBe(-1);
    expect(compareVersion("1.2.3", "1.3.0")).toBe(-1);
    expect(compareVersion("1.2.3", "2.0.0")).toBe(-1);
  });
  it("returns 1 when left is newer", () => {
    expect(compareVersion("1.2.4", "1.2.3")).toBe(1);
    expect(compareVersion("2.0.0", "1.99.99")).toBe(1);
  });
  it("treats missing parts as zero", () => {
    expect(compareVersion("1",   "1.0.0")).toBe(0);
    expect(compareVersion("2",   "1.5")).toBe(1);
    expect(compareVersion("1.5", "2")).toBe(-1);
  });
  it("treats non-numeric segments as zero (defensive — server controls the values)", () => {
    expect(compareVersion("1.x.0", "1.0.0")).toBe(0);
  });

  // Specific scenarios mirroring the server-side gate
  describe("upgrade gate scenarios", () => {
    it("blocked: caller below minimum", () => {
      const minimum = "1.2.0";
      expect(compareVersion("1.1.9", minimum)).toBe(-1);
    });
    it("update-available: caller below latest but at/above minimum", () => {
      const minimum = "1.0.0";
      const latest  = "1.4.0";
      expect(compareVersion("1.2.0", minimum)).toBeGreaterThanOrEqual(0);
      expect(compareVersion("1.2.0", latest)).toBe(-1);
    });
    it("at-latest: no block, no nudge", () => {
      expect(compareVersion("1.4.0", "1.4.0")).toBe(0);
    });
  });
});
