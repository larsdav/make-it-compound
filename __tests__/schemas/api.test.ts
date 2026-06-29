/**
 * Tests for schemas/api — request body and response shape validators.
 */

import {
  subscribeRequestSchema,
  adminInviteRequestSchema,
  adminInviteResendRequestSchema,
  accountDeleteRequestSchema,
  transactionExportQuerySchema,
  invitesRedeemQuerySchema,
  plaidWebhookEnvelopeSchema,
  requestMagicLinkSchema,
} from "@/schemas/api";
import { transactionSchema, transactionsResponseSchema } from "@/schemas/api/responses";

describe("subscribeRequestSchema", () => {
  it("accepts a valid email with optional firstName", () => {
    expect(subscribeRequestSchema.safeParse({ email: "a@b.co", firstName: "Ada", audience: "consumer" }).success).toBe(true);
    expect(subscribeRequestSchema.safeParse({ email: "a@b.co", audience: "consumer" }).success).toBe(true);
  });

  it("rejects missing email", () => {
    expect(subscribeRequestSchema.safeParse({ audience: "consumer" }).success).toBe(false);
  });

  it("rejects firstName over 60 chars", () => {
    const r = subscribeRequestSchema.safeParse({ email: "a@b.co", firstName: "x".repeat(61), audience: "consumer" });
    expect(r.success).toBe(false);
  });

  it("lowercases the email", () => {
    const r = subscribeRequestSchema.parse({ email: "USER@EXAMPLE.COM", audience: "consumer" });
    expect(r.email).toBe("user@example.com");
  });
});

describe("adminInviteRequestSchema", () => {
  it("accepts a fully-specified payload", () => {
    const r = adminInviteRequestSchema.safeParse({
      email:          "client@example.com",
      first_name:     "Jane",
      last_name:      "Doe",
      household_size: "3",
    });
    expect(r.success).toBe(true);
    if (r.success) expect(r.data.household_size).toBe(3);
  });

  it("coerces empty/invalid household_size to null", () => {
    expect(adminInviteRequestSchema.parse({ email: "a@b.co" }).household_size).toBeNull();
    expect(adminInviteRequestSchema.parse({ email: "a@b.co", household_size: "" }).household_size).toBeNull();
    expect(adminInviteRequestSchema.parse({ email: "a@b.co", household_size: "abc" }).household_size).toBeNull();
  });

  it("rejects an invalid email", () => {
    expect(adminInviteRequestSchema.safeParse({ email: "not-an-email" }).success).toBe(false);
  });
});

describe("adminInviteResendRequestSchema", () => {
  it("requires a UUID id", () => {
    expect(adminInviteResendRequestSchema.safeParse({ id: "550e8400-e29b-41d4-a716-446655440000" }).success).toBe(true);
    expect(adminInviteResendRequestSchema.safeParse({ id: "" }).success).toBe(false);
  });
});

describe("accountDeleteRequestSchema", () => {
  it("requires the literal confirmation string", () => {
    expect(accountDeleteRequestSchema.safeParse({ confirm: "delete my account" }).success).toBe(true);
    expect(accountDeleteRequestSchema.safeParse({ confirm: "DELETE MY ACCOUNT" }).success).toBe(false);
    expect(accountDeleteRequestSchema.safeParse({ confirm: "yes" }).success).toBe(false);
  });
});

describe("transactionExportQuerySchema", () => {
  it("requires YYYY-MM month format", () => {
    expect(transactionExportQuerySchema.safeParse({ month: "2026-05" }).success).toBe(true);
    expect(transactionExportQuerySchema.safeParse({ month: "2026-5" }).success).toBe(false);
    expect(transactionExportQuerySchema.safeParse({ month: "" }).success).toBe(false);
  });
});

describe("invitesRedeemQuerySchema", () => {
  it("requires a non-empty token and caps the length", () => {
    expect(invitesRedeemQuerySchema.safeParse({ token: "x".repeat(43) }).success).toBe(true);
    expect(invitesRedeemQuerySchema.safeParse({ token: "" }).success).toBe(false);
    expect(invitesRedeemQuerySchema.safeParse({ token: "x".repeat(201) }).success).toBe(false);
  });
});

describe("plaidWebhookEnvelopeSchema", () => {
  it("accepts a minimal envelope and preserves passthrough fields", () => {
    const r = plaidWebhookEnvelopeSchema.parse({
      webhook_type: "TRANSACTIONS",
      webhook_code: "SYNC_UPDATES_AVAILABLE",
      item_id:      "abc123",
      new_transactions: 5, // passthrough
    });
    expect(r.webhook_type).toBe("TRANSACTIONS");
    expect((r as unknown as { new_transactions: number }).new_transactions).toBe(5);
  });

  it("requires webhook_type", () => {
    expect(plaidWebhookEnvelopeSchema.safeParse({}).success).toBe(false);
  });
});

describe("requestMagicLinkSchema", () => {
  it("requires email and a URL", () => {
    expect(requestMagicLinkSchema.safeParse({ email: "a@b.co", redirectTo: "https://x.co" }).success).toBe(true);
    expect(requestMagicLinkSchema.safeParse({ email: "a@b.co", redirectTo: "not a url" }).success).toBe(false);
  });
});

describe("transactionSchema — household `owner` attribution", () => {
  const base = {
    id: "t1", date: "2026-05-15", merchantName: "Coffee", name: "Coffee",
    amountCents: 500, categoryId: null, accountId: "acc1", notes: null,
    pending: false, logoUrl: null, createdAt: "2026-05-15T10:00:00Z",
    excludedFromRate: false,
  };

  it("parses a row WITHOUT owner (own row / solo user / older server)", () => {
    expect(transactionSchema.safeParse(base).success).toBe(true);
  });

  it("parses a row with owner: null (caller's own row)", () => {
    expect(transactionSchema.safeParse({ ...base, owner: null }).success).toBe(true);
  });

  it("parses a sibling's row with a full owner object (avatar or null)", () => {
    const withAvatar = transactionSchema.safeParse({
      ...base, owner: { id: "u2", name: "Bob", avatarUrl: "https://assets.test/a.webp" },
    });
    expect(withAvatar.success).toBe(true);
    const withInitials = transactionSchema.safeParse({
      ...base, owner: { id: "u2", name: "Bob", avatarUrl: null },
    });
    expect(withInitials.success).toBe(true);
  });

  it("rejects a malformed owner (missing required fields)", () => {
    expect(transactionSchema.safeParse({ ...base, owner: { name: "Bob" } }).success).toBe(false);
  });

  it("round-trips through the list response shape", () => {
    const parsed = transactionsResponseSchema.safeParse({
      transactions: [base, { ...base, id: "t2", owner: { id: "u2", name: "Bob", avatarUrl: null } }],
      nextCursor: null,
    });
    expect(parsed.success).toBe(true);
  });
});
