import { sha256Hex, timingSafeEqualStr } from "@/lib/crypto";

describe("sha256Hex", () => {
  it("returns a 64-character lowercase hex string", async () => {
    const result = await sha256Hex("hello");
    expect(result).toHaveLength(64);
    expect(result).toMatch(/^[0-9a-f]+$/);
  });

  it("produces the correct SHA-256 digest for 'hello'", async () => {
    // Known SHA-256("hello") = 2cf24dba...
    const result = await sha256Hex("hello");
    expect(result).toBe("2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824");
  });

  it("produces the correct SHA-256 digest for an empty string", async () => {
    // Known SHA-256("") = e3b0c44298fc1c149afb...
    const result = await sha256Hex("");
    expect(result).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
  });

  it("is deterministic — same input always yields the same digest", async () => {
    const a = await sha256Hex("test-input-123");
    const b = await sha256Hex("test-input-123");
    expect(a).toBe(b);
  });

  it("different inputs produce different digests", async () => {
    const a = await sha256Hex("foo");
    const b = await sha256Hex("bar");
    expect(a).not.toBe(b);
  });

  it("handles Unicode input", async () => {
    const result = await sha256Hex("héllo");
    expect(result).toHaveLength(64);
    expect(result).toMatch(/^[0-9a-f]+$/);
    // Different from ASCII "hello"
    const ascii = await sha256Hex("hello");
    expect(result).not.toBe(ascii);
  });

  it("handles long strings without error", async () => {
    const longStr = "a".repeat(10_000);
    const result = await sha256Hex(longStr);
    expect(result).toHaveLength(64);
  });
});

describe("timingSafeEqualStr", () => {
  it("returns true for identical strings", () => {
    expect(timingSafeEqualStr("abc", "abc")).toBe(true);
  });

  it("returns false for different strings of the same length", () => {
    expect(timingSafeEqualStr("abc", "abd")).toBe(false);
  });

  it("returns false when first string is longer", () => {
    expect(timingSafeEqualStr("abcd", "abc")).toBe(false);
  });

  it("returns false when second string is longer", () => {
    expect(timingSafeEqualStr("abc", "abcd")).toBe(false);
  });

  it("returns true for empty strings", () => {
    expect(timingSafeEqualStr("", "")).toBe(true);
  });

  it("returns false when one is empty and the other is not", () => {
    expect(timingSafeEqualStr("", "a")).toBe(false);
    expect(timingSafeEqualStr("a", "")).toBe(false);
  });

  it("is case-sensitive", () => {
    expect(timingSafeEqualStr("ABC", "abc")).toBe(false);
  });

  it("handles strings that differ only in the last character", () => {
    // Important for timing-safety: a naive early-exit would short-circuit here
    const a = "a".repeat(100) + "x";
    const b = "a".repeat(100) + "y";
    expect(timingSafeEqualStr(a, b)).toBe(false);
  });

  it("handles long equal strings", () => {
    const s = "x".repeat(1000);
    expect(timingSafeEqualStr(s, s)).toBe(true);
  });

  it("handles Unicode strings", () => {
    expect(timingSafeEqualStr("héllo", "héllo")).toBe(true);
    expect(timingSafeEqualStr("héllo", "hello")).toBe(false);
  });
});
