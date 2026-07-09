/**
 * Shared helpers for the Compound Wrapped public share link (growth WS-14
 * follow-on). The web Server Actions (app/(app)/app/wrapped/actions.ts) and
 * the REST mirror (GET/POST/DELETE /api/wrapped/share) both call these —
 * single writer, no drift. The public page (/wrapped/share/[token]) reads
 * only through loadPublicWrappedSnapshot.
 *
 * PRIVACY MODEL (non-negotiable — enforced here, tested in
 * __tests__/lib/wrapped-share.test.ts):
 *   • Sharing is an EXPLICIT user action; nothing is public until the owner
 *     creates a link.
 *   • The public snapshot is a WHITELIST: counts, percentages, booleans, the
 *     methodology-neutral method label, and playful superlatives derived
 *     from those numbers. NEVER dollar amounts, account/institution names,
 *     merchant names, or category names (a category name can itself be
 *     sensitive — `topCategory` is deliberately excluded).
 *   • The snapshot is FROZEN at share time (stored JSON) — the public page
 *     never re-derives, so later data changes can't leak. Reads re-parse the
 *     stored JSON through the whitelist schema, stripping anything else
 *     (defense in depth).
 *   • The token (= row id) is 64 hex chars from crypto randomBytes(32) —
 *     unguessable.
 *   • Revocable: revoke stamps `revoked_at` (rows are history, never
 *     deleted) and the public page 404s. Re-sharing after a revoke mints a
 *     FRESH token (rotation); creating while a share is already active is
 *     idempotent and returns the existing link unchanged, so a URL the user
 *     already posted never silently changes.
 */

import { randomBytes } from "node:crypto";
import { z } from "zod";
import type { CompoundEnv } from "@/lib/db/env";
import {
  computeAnnualWrapped,
  MIN_WRAPPED_MONTHS,
  type AnnualWrapped,
} from "@/lib/reports/annual";
import { resolveClientBudgetMethod } from "@/lib/budget-methods/resolve";
import { BUDGET_METHOD_INFO } from "@/lib/budget-methods/types";
import { SITE_URL } from "@/lib/constants";
import { auditAction } from "@/lib/audit";
import { track } from "@/lib/analytics/track";

/**
 * THE public whitelist. Everything the /wrapped/share/[token] page can ever
 * show is a field of this schema — plain-object parse (not passthrough), so
 * unknown keys in a stored snapshot are STRIPPED on read. Adding a field
 * here is a privacy decision: counts/percentages/booleans/neutral labels
 * only, never dollar amounts or user-named entities.
 */
export const wrappedShareSnapshotSchema = z.object({
  year:                z.number().int(),
  monthsActive:        z.number().int().nonnegative(),
  transactionCount:    z.number().int().nonnegative(),
  /** Whole-percent savings rate (0–100) or null when income wasn't tracked. */
  savingsRatePct:      z.number().int().min(0).max(100).nullable(),
  goalsCompletedCount: z.number().int().nonnegative(),
  winsCelebrated:      z.number().int().nonnegative(),
  /** Direction only — never the amount. */
  paidDownDebt:        z.boolean(),
  /** Direction only — never the amount. Null = net worth not tracked. */
  netWorthGrew:        z.boolean().nullable(),
  /** Methodology-neutral display name from BUDGET_METHOD_INFO (e.g.
   *  "Envelope", "50/30/20") — never a trademarked method name, never a
   *  user-defined string. Null when the user hasn't picked a method. */
  methodLabel:         z.string().nullable(),
  /** Playful titles derived ONLY from the whitelisted numbers above. */
  superlatives:        z.array(z.string()),
});

export type WrappedShareSnapshot = z.infer<typeof wrappedShareSnapshotSchema>;

/** Playful superlatives, derived from whitelisted numbers ONLY (pure — tested). */
export function deriveWrappedSuperlatives(
  s: Pick<
    WrappedShareSnapshot,
    "monthsActive" | "savingsRatePct" | "goalsCompletedCount" | "paidDownDebt" | "netWorthGrew" | "winsCelebrated"
  >,
): string[] {
  const out: string[] = [];
  if (s.monthsActive >= 12) out.push("Showed up all 12 months");
  else if (s.monthsActive >= 6) out.push(`${s.monthsActive} months of showing up`);
  if (s.savingsRatePct !== null && s.savingsRatePct >= 20) out.push("Serious saver");
  if (s.goalsCompletedCount >= 3) out.push("Serial goal-finisher");
  else if (s.goalsCompletedCount >= 1) out.push("Goal getter");
  if (s.paidDownDebt) out.push("Debt slayer");
  if (s.netWorthGrew) out.push("Net worth: up and to the right");
  if (s.winsCelebrated >= 10) out.push("Win collector");
  return out.slice(0, 3);
}

/**
 * Build the frozen public snapshot from a full AnnualWrapped payload (pure —
 * tested). EXPLICIT field picks — never a spread — so sensitive fields
 * (totalSpentCents, totalIncomeCents, debtPaidCents, netWorth*Cents,
 * topCategory) can never leak into the stored JSON.
 */
export function buildWrappedShareSnapshot(
  w: AnnualWrapped,
  methodLabel: string | null,
): WrappedShareSnapshot {
  const base = {
    year:                w.year,
    monthsActive:        w.monthsActive,
    transactionCount:    w.transactionCount,
    savingsRatePct:      w.savingsRatePct,
    goalsCompletedCount: w.goalsCompletedCount,
    winsCelebrated:      w.winsCelebrated,
    paidDownDebt:        w.debtPaidCents > 0,
    netWorthGrew:        w.netWorthDeltaCents === null ? null : w.netWorthDeltaCents > 0,
    methodLabel,
  };
  return { ...base, superlatives: deriveWrappedSuperlatives(base) };
}

/** 64 hex chars of CSPRNG output — the unguessable share token. */
export function generateWrappedShareToken(): string {
  return randomBytes(32).toString("hex");
}

export function wrappedShareUrl(token: string): string {
  return `${SITE_URL}/wrapped/share/${token}`;
}

export interface WrappedShareRecord {
  token:     string;
  year:      number;
  url:       string;
  createdAt: string;
}

export type CreateWrappedShareResult =
  | { status: "created" | "existing"; share: WrappedShareRecord }
  /** Under MIN_WRAPPED_MONTHS active months — nothing worth sharing yet. */
  | { status: "not_ready" };

/** The active (non-revoked) share for (user, year), or null. */
export async function getActiveWrappedShare(
  env: CompoundEnv,
  userId: string,
  year: number,
): Promise<WrappedShareRecord | null> {
  const row = await env.DB_CORE
    .prepare(
      `SELECT id, created_at FROM wrapped_shares
       WHERE user_id = ? AND year = ? AND revoked_at IS NULL LIMIT 1`,
    )
    .bind(userId, year)
    .first<{ id: string; created_at: string }>();
  if (!row) return null;
  return { token: row.id, year, url: wrappedShareUrl(row.id), createdAt: row.created_at };
}

/**
 * Create the caller's public share link for `year` (owner only — userId is
 * the verified caller). Idempotent while active: an existing non-revoked
 * share is returned unchanged (same token, same frozen snapshot). After a
 * revoke, a new call mints a fresh token and re-freezes the snapshot from
 * the data as of NOW (re-sharing is an explicit user action).
 */
export async function createWrappedShare(
  env: CompoundEnv,
  userId: string,
  year: number,
): Promise<CreateWrappedShareResult> {
  const existing = await getActiveWrappedShare(env, userId, year);
  if (existing) return { status: "existing", share: existing };

  const wrapped = await computeAnnualWrapped(env, userId, year);
  if (wrapped.monthsActive < MIN_WRAPPED_MONTHS) return { status: "not_ready" };

  const method = await resolveClientBudgetMethod(env, userId).catch(() => null);
  const methodLabel = method ? BUDGET_METHOD_INFO[method].name : null;
  const snapshot = buildWrappedShareSnapshot(wrapped, methodLabel);

  const token     = generateWrappedShareToken();
  const createdAt = new Date().toISOString();
  try {
    await env.DB_CORE
      .prepare(
        `INSERT INTO wrapped_shares (id, user_id, year, snapshot, created_at)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .bind(token, userId, year, JSON.stringify(snapshot), createdAt)
      .run();
  } catch (err) {
    // Unique-index race (double-click / two clients): the other writer won —
    // return its active row instead of failing.
    const raced = await getActiveWrappedShare(env, userId, year);
    if (raced) return { status: "existing", share: raced };
    throw err;
  }

  void auditAction({
    userId,
    action:       "wrapped_share.created",
    resourceType: "wrapped_share",
    resourceId:   token,
    success:      true,
    metadata:     { year: String(year) },
  });
  track(env, "wrapped_share_created", { userId, metadata: { year: String(year) } });

  return {
    status: "created",
    share:  { token, year, url: wrappedShareUrl(token), createdAt },
  };
}

/**
 * Revoke the caller's active share for `year`. Stamps `revoked_at` (rows are
 * history, never deleted) → the public page 404s immediately. Idempotent:
 * returns false when nothing was active.
 */
export async function revokeWrappedShare(
  env: CompoundEnv,
  userId: string,
  year: number,
): Promise<boolean> {
  const res = await env.DB_CORE
    .prepare(
      `UPDATE wrapped_shares SET revoked_at = ?
       WHERE user_id = ? AND year = ? AND revoked_at IS NULL`,
    )
    .bind(new Date().toISOString(), userId, year)
    .run();
  const revoked = (res.meta?.changes ?? 0) > 0;
  if (revoked) {
    void auditAction({
      userId,
      action:       "wrapped_share.revoked",
      resourceType: "wrapped_share",
      success:      true,
      metadata:     { year: String(year) },
    });
    track(env, "wrapped_share_revoked", { userId, metadata: { year: String(year) } });
  }
  return revoked;
}

/**
 * Public read for /wrapped/share/[token]: the frozen snapshot, or null when
 * the token is unknown or revoked (page → notFound()). The stored JSON is
 * re-parsed through the whitelist schema — unknown keys are STRIPPED, and a
 * snapshot that doesn't parse is treated as missing rather than partially
 * rendered.
 */
export async function loadPublicWrappedSnapshot(
  env: CompoundEnv,
  token: string,
): Promise<WrappedShareSnapshot | null> {
  // Tokens are 64 lowercase hex chars — reject anything else without a DB hit.
  if (!/^[0-9a-f]{64}$/.test(token)) return null;
  const row = await env.DB_CORE
    .prepare(`SELECT snapshot, revoked_at FROM wrapped_shares WHERE id = ? LIMIT 1`)
    .bind(token)
    .first<{ snapshot: string; revoked_at: string | null }>();
  if (!row || row.revoked_at) return null;
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(row.snapshot);
  } catch {
    return null;
  }
  const parsed = wrappedShareSnapshotSchema.safeParse(parsedJson);
  return parsed.success ? parsed.data : null;
}
