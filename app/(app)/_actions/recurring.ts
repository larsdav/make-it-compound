"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getEnvAsync } from "@/lib/cf-context";
import { auditAction } from "@/lib/audit";
import { toUserMessage } from "@/lib/errors";
import { requireRequestUser } from "@/lib/auth/request-user";
import { getHouseholdKey } from "@/lib/household";
import { setRecurringOverride as setOverrideDb, clearRecurringOverride as clearOverrideDb, setRecurringFrequency as setFrequencyDb, setRecurringExpectedAmount as setExpectedAmountDb, setStaleSnoozed as setStaleSnoozedDb } from "@/lib/recurring-overrides";
import { invalidateRecurringCaches } from "@/lib/recurring";
import { getDbs, log } from "./shared";

// ── Recurring overrides ──────────────────────────────────────────────────────

const overrideKindSchema = z.enum(["exclude", "force_include"]);
const merchantKeySchema  = z.string().min(1).max(200);

/**
 * Mark a merchant as either "not a subscription" (exclude) or "definitely
 * a subscription" (force_include). Household-shared per migration 0011.
 *
 * Invalidates the bills-recurring KV cache afterward so the page picks
 * up the change immediately instead of waiting for the 4h TTL.
 */
export async function setRecurringOverride(merchantKey: string, kind: "exclude" | "force_include") {
  if (!merchantKeySchema.safeParse(merchantKey).success) return { error: "Invalid merchant" };
  if (!overrideKindSchema.safeParse(kind).success) return { error: "Invalid kind" };
  const user = await requireRequestUser();
  const { env } = await getDbs();
  try {
    await setOverrideDb(user.id, merchantKey, kind, env);
    await invalidateRecurringCache(user.id, env);
  } catch (err) {
    return { error: toUserMessage(err) };
  }
  void auditAction({
    userId:       user.id,
    action:       "recurring.override_set",
    resourceType: "recurring_override",
    success:      true,
    metadata:     { merchant: merchantKey, kind },
  });
  revalidatePath("/app/subscriptions");
  revalidatePath("/app/forecast");
  revalidatePath("/app");
  return {};
}

/**
 * Set/clear the billing-frequency override for a merchant. Cadence is
 * either months-based ({ months: N }) or days-based ({ days: N }); null
 * clears the override. The two units are mutually exclusive — the lib
 * persists whichever the caller passes and nulls the other column.
 *
 * Used on /app/subscriptions to mark non-monthly subs (quarterly /
 * annual / weekly daycare Venmo / biweekly paycheck) so the per-month
 * equivalent renders correctly.
 */
export async function setRecurringFrequency(
  merchantKey: string,
  frequency:   { months: number } | { days: number } | null,
) {
  log.info("recurring_freq.received", { merchantKey, frequency });
  if (!merchantKeySchema.safeParse(merchantKey).success) return { error: "Invalid merchant" };
  if (frequency && "months" in frequency) {
    if (!Number.isInteger(frequency.months) || frequency.months < 1 || frequency.months > 36) {
      return { error: "Frequency must be 1-36 months" };
    }
  } else if (frequency && "days" in frequency) {
    if (!Number.isInteger(frequency.days) || frequency.days < 1 || frequency.days > 365) {
      return { error: "Frequency must be 1-365 days" };
    }
  }
  const user = await requireRequestUser();
  const { env } = await getDbs();
  try {
    await setFrequencyDb(user.id, merchantKey, frequency, env);
    await invalidateRecurringCache(user.id, env);
  } catch (err) {
    return { error: toUserMessage(err) };
  }
  void auditAction({
    userId:       user.id,
    action:       "recurring.override_set",
    resourceType: "recurring_override",
    success:      true,
    metadata:     { merchant: merchantKey, frequency },
  });
  revalidatePath("/app/subscriptions");
  revalidatePath("/app/forecast");
  revalidatePath("/app");
  return {};
}

/**
 * Pin or clear the user's expected charge amount for a recurring merchant.
 * Pass `null` to clear. Cents-based to avoid float drift; the UI converts
 * dollars in. tolerancePct is optional and defaults at the lib layer.
 *
 * Setting an expected amount implicitly marks the merchant as a real
 * subscription (kind='force_include') — the same auto-promote behavior
 * as setRecurringFrequency.
 */
export async function setRecurringExpectedAmount(
  merchantKey: string,
  value:       { expectedCents: number; tolerancePct?: number } | null,
) {
  if (!merchantKeySchema.safeParse(merchantKey).success) return { error: "Invalid merchant" };
  if (value) {
    if (!Number.isInteger(value.expectedCents) || value.expectedCents < 1 || value.expectedCents > 1_000_000) {
      return { error: "Expected amount must be between $0.01 and $10,000" };
    }
    if (typeof value.tolerancePct === "number") {
      if (!Number.isInteger(value.tolerancePct) || value.tolerancePct < 1 || value.tolerancePct > 100) {
        return { error: "Tolerance must be 1-100%" };
      }
    }
  }
  const user = await requireRequestUser();
  const { env } = await getDbs();
  try {
    await setExpectedAmountDb(user.id, merchantKey, value, env);
    await invalidateRecurringCache(user.id, env);
  } catch (err) {
    return { error: toUserMessage(err) };
  }
  void auditAction({
    userId:       user.id,
    action:       "recurring.override_set",
    resourceType: "recurring_override",
    success:      true,
    metadata:     { merchant: merchantKey, expectedAmount: value },
  });
  revalidatePath("/app/subscriptions");
  revalidatePath("/app/forecast");
  revalidatePath("/app/bills");
  revalidatePath("/app");
  return {};
}

export async function clearRecurringOverride(merchantKey: string) {
  if (!merchantKeySchema.safeParse(merchantKey).success) return { error: "Invalid merchant" };
  const user = await requireRequestUser();
  const { env } = await getDbs();
  try {
    await clearOverrideDb(user.id, merchantKey, env);
    await invalidateRecurringCache(user.id, env);
  } catch (err) {
    return { error: toUserMessage(err) };
  }
  void auditAction({
    userId:       user.id,
    action:       "recurring.override_cleared",
    resourceType: "recurring_override",
    success:      true,
    metadata:     { merchant: merchantKey },
  });
  revalidatePath("/app/subscriptions");
  revalidatePath("/app/forecast");
  revalidatePath("/app");
  return {};
}

/**
 * Snooze the "Possibly cancelled" badge for one detection cycle.
 *
 * The snooze duration is derived from the subscription's frequency so the
 * badge comes back automatically at the right time:
 *   monthly  → ~52 days   (30 × 1.5 + 7)
 *   quarterly → ~142 days
 *   annual   → ~554 days (~18 months)
 *
 * If the sub still hasn't charged by then, it's flagged again — no
 * permanent suppression, no cleanup job needed.
 */
export async function snoozeStaleSubscription(
  merchantKey:     string,
  frequencyMonths: number,
  frequencyDays:   number | null,
) {
  if (!merchantKeySchema.safeParse(merchantKey).success) return { error: "Invalid merchant" };
  // Days-based cadences (weekly/biweekly) carry frequencyMonths=0 — the cadence
  // lives in frequencyDays. Only range-check frequencyMonths when it's the
  // active unit (no frequencyDays); otherwise 0 is valid and expected.
  if (frequencyDays !== null) {
    if (!Number.isInteger(frequencyDays) || frequencyDays < 1 || frequencyDays > 365) {
      return { error: "Frequency must be 1-365 days" };
    }
  } else if (!Number.isInteger(frequencyMonths) || frequencyMonths < 1 || frequencyMonths > 36) {
    return { error: "Frequency must be 1-36 months" };
  }
  const user = await requireRequestUser();
  const { env }  = await getDbs();
  await setStaleSnoozedDb(user.id, merchantKey, frequencyMonths, frequencyDays, env);
  await invalidateRecurringCaches(user.id, env);
  void auditAction({
    userId:       user.id,
    action:       "recurring.override_set",
    resourceType: "recurring_override",
    success:      true,
    metadata:     { merchant: merchantKey, snooze: true },
  });
  revalidatePath("/app/subscriptions");
  revalidatePath("/app/forecast");
  revalidatePath("/app");
  return {};
}

async function invalidateRecurringCache(userId: string, env: Awaited<ReturnType<typeof getEnvAsync>>) {
  const d = new Date();
  const mk = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
  const { householdId } = await getHouseholdKey(userId, env);
  const scopePart = householdId ? `hh:${householdId}` : userId;
  await Promise.all([
    env.KV_CACHE.delete(`recurring:${scopePart}:${mk}`),
    env.KV_CACHE.delete(`bills:${scopePart}:${mk}`),
    env.KV_CACHE.delete(`income:${scopePart}:${mk}`),
    // Also clear any pre-scope legacy keys for this user, so the rollout
    // doesn't leave a stale slot behind.
    env.KV_CACHE.delete(`recurring:${userId}:${mk}`),
    env.KV_CACHE.delete(`bills:${userId}:${mk}`),
    env.KV_CACHE.delete(`income:${userId}:${mk}`),
  ]);
}
