/**
 * Reusable Zod building blocks used across all schemas.
 *
 * Keep schemas DRY by composing these primitives rather than re-stating
 * constraints. Every primitive carries a real-world rationale in its comment
 * so you can update it from one place when a business rule changes.
 */

import { z } from "zod";

// ── Identifiers ───────────────────────────────────────────────────────────────

/** UUID v4 — used for every primary key in our database. */
export const uuid = z.string().uuid();

/** Optional UUID — accepts an empty string and coerces it to null. */
export const optionalUuid = z
  .union([z.string().uuid(), z.literal("")])
  .transform((v) => (v === "" ? null : v))
  .nullable();

// ── Strings with safe upper bounds ────────────────────────────────────────────

/** Short label, e.g. category names, debt names, goal names. */
export const shortText  = z.string().trim().min(1).max(100);

/** Optional short label. */
export const optionalShortText = z.string().trim().max(100).optional().nullable();

/** Medium text, e.g. patterns, merchant names, transaction names. */
export const mediumText = z.string().trim().min(1).max(200);

/** Long text, e.g. transaction notes, coaching notes. */
export const longText   = z.string().trim().max(500);

/** Coaching / admin note — up to 5 000 chars. */
export const richText   = z.string().trim().max(5_000);

/** Lowercased trimmed email; rejects anything that isn't a syntactically valid address. */
export const email = z
  .string()
  .trim()
  .toLowerCase()
  .email({ message: "Enter a valid email address." })
  .max(254); // RFC 5321 mailbox limit

/** HTTPS-only URL (we never accept http: in production). */
export const httpsUrl = z
  .string()
  .trim()
  .url()
  .refine((u) => u.startsWith("https://") || u.startsWith("http://localhost"), {
    message: "URL must use HTTPS (or http://localhost for development).",
  });

// ── Dates ─────────────────────────────────────────────────────────────────────

/** Date in ISO YYYY-MM-DD format. Reject anything that isn't a real calendar date. */
export const isoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Date must be YYYY-MM-DD.")
  .refine((s) => {
    // Verify the components round-trip through Date — catches Feb 30, Apr 31, etc.
    // (raw `new Date()` silently rolls overflow, e.g. Feb 30 → Mar 2.)
    const [y, m, d] = s.split("-").map(Number) as [number, number, number];
    const dt = new Date(Date.UTC(y, m - 1, d));
    return (
      dt.getUTCFullYear() === y &&
      dt.getUTCMonth()    === m - 1 &&
      dt.getUTCDate()     === d
    );
  }, "Date is not valid.");

/** Optional ISO date — also accepts empty string (treated as null). */
export const optionalIsoDate = z
  .union([isoDate, z.literal("")])
  .transform((v) => (v === "" ? null : v))
  .nullable();

/** Month in YYYY-MM format (for analytics filters, exports). */
export const isoMonth = z.string().regex(/^\d{4}-\d{2}$/, "Month must be YYYY-MM.");

/** First-of-month ISO date (the canonical form we store budgets and snapshots as). */
export const monthStartDate = z
  .string()
  .regex(/^\d{4}-\d{2}-01$/, "Month start must be YYYY-MM-01.");

/** Full ISO 8601 timestamp string. */
export const isoTimestamp = z
  .string()
  .datetime({ offset: true, message: "Must be a valid ISO 8601 timestamp." });

// ── Money ─────────────────────────────────────────────────────────────────────

const MAX_MONEY_CENTS = 1_000_000_000_00; // 1 billion dollars — well above any realistic account

/**
 * Monetary value stored as integer cents.
 * - Must be a finite safe integer
 * - Can be negative (credit-card balances, refunds) but bounded
 */
export const moneyCents = z
  .number()
  .int("Amount must be a whole number of cents (no fractional cents).")
  .finite()
  .min(-MAX_MONEY_CENTS, "Amount is below the allowed minimum.")
  .max( MAX_MONEY_CENTS, "Amount is above the allowed maximum.");

/** Strictly non-negative cents (e.g. budget amounts, target amounts). */
export const positiveMoneyCents = z
  .number()
  .int("Amount must be a whole number of cents (no fractional cents).")
  .finite()
  .min(0, "Amount cannot be negative.")
  .max(MAX_MONEY_CENTS, "Amount is above the allowed maximum.");

/**
 * User-facing money string — accepts the formats our forms produce:
 * "1234", "1234.5", "1234.56". Up to 2 decimal places, optional decimal.
 * Empty string is allowed and treated as zero by callers.
 */
export const moneyString = z
  .string()
  .regex(/^\d{0,10}(\.\d{0,2})?$/, "Enter a valid dollar amount (e.g. 12.34).");

/** Money string but required (must be non-empty and parseable to a positive number). */
export const requiredMoneyString = z
  .string()
  .regex(/^\d{1,10}(\.\d{1,2})?$/, "Enter a valid positive dollar amount.");

/**
 * APR / interest rate as a percentage string. Up to 4 decimal places so we can
 * faithfully represent published rates like "5.2375%".
 */
export const aprString = z
  .string()
  .regex(/^\d{0,3}(\.\d{0,4})?$/, "Enter a valid APR (e.g. 5.25).");

// ── Numeric ───────────────────────────────────────────────────────────────────

/** Basis points: 0 – 100 000 (i.e. 0 % – 1 000 %). */
export const basisPoints = z.number().int().min(0).max(100_000);

/** Household size: 1 – 20. */
export const householdSize = z.number().int().min(1).max(20);

/** Page-size limit for paginated queries. */
export const pageLimit = z.number().int().min(1).max(500);

// ── Conversions ───────────────────────────────────────────────────────────────

/** Convert a moneyString (dollars) to integer cents. Returns 0 for empty string. */
export function dollarsToCents(value: string): number {
  if (!value) return 0;
  return Math.round(parseFloat(value) * 100);
}

/** Convert an APR percentage string to integer basis points. */
export function aprToBasisPoints(value: string): number {
  if (!value) return 0;
  return Math.round(parseFloat(value) * 100);
}
