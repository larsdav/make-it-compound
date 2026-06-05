import {
  normalizeCode,
  RECOVERY_CODES_PER_USER,
} from "@/lib/mfa/recovery-codes";

describe("normalizeCode", () => {
  it("uppercases lowercase letters", () => {
    expect(normalizeCode("abcde-fghij")).toBe("ABCDEFGHIJ");
  });

  it("strips hyphens", () => {
    expect(normalizeCode("ABCDE-FGHIJ")).toBe("ABCDEFGHIJ");
  });

  it("strips spaces", () => {
    expect(normalizeCode("ABCDE FGHIJ")).toBe("ABCDEFGHIJ");
  });

  it("strips hyphens AND spaces simultaneously", () => {
    expect(normalizeCode("ab cde - fgh ij")).toBe("ABCDEFGHIJ");
  });

  it("handles a code already in normalized form", () => {
    expect(normalizeCode("ABCDEFGHIJ")).toBe("ABCDEFGHIJ");
  });

  it("handles empty string", () => {
    expect(normalizeCode("")).toBe("");
  });

  it("strips multiple consecutive dashes", () => {
    expect(normalizeCode("AB--CD")).toBe("ABCD");
  });

  it("preserves digits (base32 alphabet includes digits)", () => {
    expect(normalizeCode("23456789")).toBe("23456789");
  });

  it("removes all whitespace types — tab, newline", () => {
    // The regex is [\s-] so \t and \n are stripped
    expect(normalizeCode("ABC\tDEF\nGHIJ")).toBe("ABCDEFGHIJ");
  });

  it("is idempotent — normalizing twice gives the same result", () => {
    const code = " ab-cd EF ";
    expect(normalizeCode(normalizeCode(code))).toBe(normalizeCode(code));
  });
});

describe("RECOVERY_CODES_PER_USER", () => {
  it("is 8", () => {
    expect(RECOVERY_CODES_PER_USER).toBe(8);
  });
});
