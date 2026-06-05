import { signUnsubToken, verifyUnsubToken, type UnsubKind } from "@/lib/unsub-token";

const TEST_KEY = "a".repeat(64); // 64 hex chars, valid AES-256 key format

describe("signUnsubToken", () => {
  beforeEach(() => {
    process.env.DATA_ENCRYPTION_KEY = TEST_KEY;
  });

  afterEach(() => {
    delete process.env.DATA_ENCRYPTION_KEY;
  });

  it("throws when DATA_ENCRYPTION_KEY is not set", async () => {
    delete process.env.DATA_ENCRYPTION_KEY;
    await expect(signUnsubToken("user-123", "nudge")).rejects.toThrow(
      "DATA_ENCRYPTION_KEY not configured"
    );
  });

  it("returns a string in the format userId.base64urlSig", async () => {
    const token = await signUnsubToken("user-123", "nudge");
    const dot = token.indexOf(".");
    expect(dot).toBeGreaterThan(0);
    // userId part
    expect(token.slice(0, dot)).toBe("user-123");
    // sig part — base64url chars only (no +, /, =)
    const sig = token.slice(dot + 1);
    expect(sig).toMatch(/^[A-Za-z0-9\-_]+$/);
  });

  it("produces different tokens for different users", async () => {
    const t1 = await signUnsubToken("user-1", "nudge");
    const t2 = await signUnsubToken("user-2", "nudge");
    expect(t1).not.toBe(t2);
  });

  it("produces different tokens for different types", async () => {
    const t1 = await signUnsubToken("user-1", "nudge");
    const t2 = await signUnsubToken("user-1", "wins");
    expect(t1).not.toBe(t2);
  });

  it("produces deterministic tokens — same inputs yield same output", async () => {
    const t1 = await signUnsubToken("user-123", "monthly_report");
    const t2 = await signUnsubToken("user-123", "monthly_report");
    expect(t1).toBe(t2);
  });
});

describe("verifyUnsubToken", () => {
  beforeEach(() => {
    process.env.DATA_ENCRYPTION_KEY = TEST_KEY;
  });

  afterEach(() => {
    delete process.env.DATA_ENCRYPTION_KEY;
  });

  it("returns null when DATA_ENCRYPTION_KEY is not set", async () => {
    delete process.env.DATA_ENCRYPTION_KEY;
    const token = "user-123.fakesig";
    expect(await verifyUnsubToken(token, "nudge")).toBeNull();
  });

  it("returns the userId for a valid token", async () => {
    const token = await signUnsubToken("user-abc", "wins");
    expect(await verifyUnsubToken(token, "wins")).toBe("user-abc");
  });

  it("returns null for a tampered signature", async () => {
    const token = await signUnsubToken("user-abc", "wins");
    const tampered = token.slice(0, -3) + "xxx";
    expect(await verifyUnsubToken(tampered, "wins")).toBeNull();
  });

  it("returns null when the type does not match the one used to sign", async () => {
    const token = await signUnsubToken("user-abc", "nudge");
    expect(await verifyUnsubToken(token, "wins")).toBeNull();
  });

  it("returns null for a token with no dot separator", async () => {
    expect(await verifyUnsubToken("nodot", "nudge")).toBeNull();
  });

  it("returns null for a token with a dot at position 0", async () => {
    expect(await verifyUnsubToken(".dosig", "nudge")).toBeNull();
  });

  it("returns null for a token with invalid base64url in the sig", async () => {
    expect(await verifyUnsubToken("user-123.!!!invalid!!!", "nudge")).toBeNull();
  });

  it("verifies all UnsubKind types", async () => {
    const kinds: UnsubKind[] = ["nudge", "wins", "monthly_report", "all"];
    for (const kind of kinds) {
      const token = await signUnsubToken("user-xyz", kind);
      expect(await verifyUnsubToken(token, kind)).toBe("user-xyz");
    }
  });
});
