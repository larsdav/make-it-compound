"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { auditAction } from "@/lib/audit";
import { toUserMessage } from "@/lib/errors";
import { requireRequestUser } from "@/lib/auth/request-user";
import { invalidateProfileCache } from "@/lib/subscription";
import { flushBookmark } from "@/lib/db/server-session";
import { dbGetPaySchedule, dbUpsertPaySchedule, dbDeletePaySchedule } from "@/lib/mutations";
import type { PayFrequency } from "@/lib/budget/pay-periods";
import { getDbs } from "./shared";

// ── Profile ──────────────────────────────────────────────────────────────────

export async function saveTimezone(timezone: string): Promise<void> {
  // Basic IANA format check — we trust the browser's Intl output, but never
  // write an arbitrary string from the client into the DB. The post-slash class
  // must allow digits: valid zones like "Etc/GMT+5" / "Etc/GMT-14" contain them,
  // and dropping them silently left those users on the UTC/default fallback.
  if (!/^[A-Za-z_]+\/[A-Za-z0-9_\/+\-]+$|^UTC$/.test(timezone)) return;
  const user = await requireRequestUser();
  const { core, env } = await getDbs();
  await core
    .prepare(
      `UPDATE profiles SET preferred_timezone = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?`,
    )
    .bind(timezone, user.id)
    .run();
  await invalidateProfileCache(env.KV_CACHE, user.id);
  await flushBookmark(core);
}

const money2dp = (label: string) =>
  z.string().regex(/^\d*\.?\d{0,2}$/, `${label} must be a number with up to 2 decimals`).optional();

/** "" / undefined → null; "12.34" → 1234 cents. */
function toCents(v: string | undefined): number | null {
  if (!v || !v.trim()) return null;
  return Math.round(parseFloat(v) * 100);
}

function anyPretaxProvided(input: {
  pretax_401k?: string; pretax_match?: string; pretax_hsa?: string; gross_income?: string;
}): boolean {
  return [input.pretax_401k, input.pretax_match, input.pretax_hsa, input.gross_income]
    .some((v) => typeof v === "string" && v.trim().length > 0);
}

const profileSchema = z.object({
  full_name: z.string().max(100, "Name must be 100 characters or fewer"),
  household_size: z.string().regex(/^\d*$/, "Household size must be a number"),
  monthly_income: z.string().regex(/^\d*\.?\d{0,2}$/, "Income must be a number with up to 2 decimals"),
  // Pre-tax paycheck buckets — see [[lib/savings/pretax]].
  pretax_401k: money2dp("401(k) contribution"),
  pretax_match: money2dp("Employer match"),
  pretax_hsa: money2dp("HSA contribution"),
  gross_income: money2dp("Gross income"),
});

export async function updateProfile(input: {
  full_name: string;
  household_size: string;
  monthly_income: string;
  pretax_401k?: string;
  pretax_match?: string;
  pretax_hsa?: string;
  gross_income?: string;
}) {
  const parsed = profileSchema.safeParse(input);
  if (!parsed.success) {
    const fieldErrors: Partial<Record<keyof typeof input, string>> = {};
    for (const issue of parsed.error.issues) {
      const key = issue.path[0] as keyof typeof input | undefined;
      if (key && !fieldErrors[key]) fieldErrors[key] = issue.message;
    }
    const first = Object.values(fieldErrors)[0] ?? "Invalid input";
    return { error: first, fieldErrors };
  }
  const user = await requireRequestUser();
  const { core, env } = await getDbs();

  try {
    await core
      .prepare(
        `UPDATE profiles SET
           full_name            = ?,
           household_size       = ?,
           monthly_income_cents = ?,
           pretax_401k_cents    = ?,
           pretax_match_cents   = ?,
           pretax_hsa_cents     = ?,
           gross_income_cents   = ?,
           pretax_source        = CASE WHEN ? THEN 'manual' ELSE pretax_source END,
           updated_at           = strftime('%Y-%m-%dT%H:%M:%fZ','now')
         WHERE id = ?`,
      )
      .bind(
        input.full_name || null,
        input.household_size ? parseInt(input.household_size, 10) : null,
        input.monthly_income ? Math.round(parseFloat(input.monthly_income) * 100) : null,
        toCents(input.pretax_401k),
        toCents(input.pretax_match),
        toCents(input.pretax_hsa),
        toCents(input.gross_income),
        // Stamp source='manual' only when the user actually set a pre-tax value,
        // so a later Plaid-detected value isn't silently relabelled on a
        // name-only profile save.
        anyPretaxProvided(input) ? 1 : 0,
        user.id,
      )
      .run();
  } catch (err) {
    return { error: toUserMessage(err) };
  }
  // full_name is a cached profile column — bust so the sidebar/header reflect
  // the rename immediately.
  await invalidateProfileCache(env.KV_CACHE, user.id);
  await flushBookmark(core);
  void auditAction({ userId: user.id, action: "profile.update", resourceType: "profile", resourceId: user.id, success: true });
  revalidatePath("/app/settings");
  return {};
}

/**
 * Dismiss the dashboard "Get the most out of Compound" checklist. UI
 * preference only — no audit log entry needed. The checklist also
 * auto-hides once every step is complete, so this is for the user who
 * wants to clear it before finishing every step.
 */
export async function dismissGettingStarted(): Promise<void> {
  const user = await requireRequestUser();
  const { core } = await getDbs();
  await core
    .prepare("UPDATE profiles SET getting_started_dismissed = 1 WHERE id = ?")
    .bind(user.id)
    .run();
  await flushBookmark(core);
  revalidatePath("/app");
}

/**
 * Permanently dismiss a one-time proactive hint for the calling user.
 * Idempotent — the PRIMARY KEY swallows a double-click. UI preference
 * only; no audit log entry. See `lib/hints.ts` for the key catalog.
 */
const hintKeySchema = z.string().regex(/^[a-z][a-z0-9_]*(\.[a-z0-9_]+)+$/, "Invalid hint key");

export async function dismissHint(hintKey: string): Promise<void> {
  if (!hintKeySchema.safeParse(hintKey).success) return;
  const user = await requireRequestUser();
  const { core } = await getDbs();
  await core
    .prepare("INSERT OR IGNORE INTO user_hint_dismissals (user_id, hint_key) VALUES (?, ?)")
    .bind(user.id, hintKey)
    .run();
  await flushBookmark(core);
  revalidatePath("/app");
}

// ── Pay schedule (Spec 3, Tier A) ─────────────────────────────────────────────

const payScheduleInputSchema = z.object({
  frequency:   z.enum(["weekly", "biweekly", "semimonthly", "monthly"]),
  anchorDate:  z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "anchorDate must be YYYY-MM-DD"),
  // Expected per-check take-home, cents. null/omitted = unknown.
  amountCents: z.number().int().min(0).max(100_000_000).nullable().optional(),
});

export type PayScheduleInput = z.infer<typeof payScheduleInputSchema>;

export async function getPaySchedule() {
  const user = await requireRequestUser();
  const { core } = await getDbs();
  const schedule = await dbGetPaySchedule(core, user.id);
  return { schedule };
}

export async function savePaySchedule(input: PayScheduleInput) {
  const parsed = payScheduleInputSchema.safeParse(input);
  if (!parsed.success) return { error: "Invalid pay schedule" };
  const user = await requireRequestUser();
  const { core } = await getDbs();
  try {
    await dbUpsertPaySchedule(core, user.id, {
      frequency:   parsed.data.frequency as PayFrequency,
      anchorDate:  parsed.data.anchorDate,
      amountCents: parsed.data.amountCents ?? null,
    });
  } catch (err) {
    return { error: toUserMessage(err) };
  }
  await flushBookmark(core);
  revalidatePath("/app/budget");
  return {};
}

export async function deletePaySchedule() {
  const user = await requireRequestUser();
  const { core } = await getDbs();
  try {
    await dbDeletePaySchedule(core, user.id);
  } catch (err) {
    return { error: toUserMessage(err) };
  }
  await flushBookmark(core);
  revalidatePath("/app/budget");
  return {};
}
