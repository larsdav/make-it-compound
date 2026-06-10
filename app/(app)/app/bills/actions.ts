"use server";

import { revalidatePath } from "next/cache";
import { getRequestUser } from "@/lib/auth/request-user";
import { getEnvAsync } from "@/lib/cf-context";
import {
  setRecurringOverride,
  clearRecurringOverride,
  setRecurringFrequency,
  type FrequencyValue,
} from "@/lib/recurring-overrides";
import { invalidateRecurringCaches } from "@/lib/recurring";
import { toUserMessage } from "@/lib/errors";
import { APP_ERRORS } from "@/lib/errors/messages";

export async function markBillNotRecurring(
  merchantKey: string,
): Promise<{ error?: string }> {
  const user = await getRequestUser();
  if (!user) return { error: "Not authenticated" };
  if (typeof merchantKey !== "string" || !merchantKey || merchantKey.length > 256) {
    return { error: "Invalid merchant" };
  }
  const env = await getEnvAsync();
  try {
    await setRecurringOverride(user.id, merchantKey, "exclude", env);
    await invalidateRecurringCaches(user.id, env);
  } catch (err) {
    return { error: toUserMessage(err, APP_ERRORS.billSaveFailed) };
  }
  revalidatePath("/app/bills");
  revalidatePath("/app");
  return {};
}

export async function undoMarkNotRecurring(
  merchantKey: string,
): Promise<{ error?: string }> {
  const user = await getRequestUser();
  if (!user) return { error: "Not authenticated" };
  if (typeof merchantKey !== "string" || !merchantKey || merchantKey.length > 256) {
    return { error: "Invalid merchant" };
  }
  const env = await getEnvAsync();
  try {
    await clearRecurringOverride(user.id, merchantKey, env);
    await invalidateRecurringCaches(user.id, env);
  } catch (err) {
    return { error: toUserMessage(err, APP_ERRORS.billSaveFailed) };
  }
  revalidatePath("/app/bills");
  revalidatePath("/app");
  return {};
}

// Reasonable bounds for a recurring bill cadence — covers daily through
// roughly biennial. Rejects nonsense / abusive values before they touch the
// DB, since TypeScript erases the FrequencyValue union at runtime.
function validateFrequency(f: unknown): { ok: true; value: FrequencyValue } | { ok: false; error: string } {
  if (f === null) return { ok: true, value: null };
  if (typeof f !== "object" || f === null) return { ok: false, error: "Invalid frequency" };
  const obj = f as Record<string, unknown>;
  if (typeof obj.months === "number" && Number.isInteger(obj.months) && obj.months >= 1 && obj.months <= 24) {
    return { ok: true, value: { months: obj.months } };
  }
  if (typeof obj.days === "number" && Number.isInteger(obj.days) && obj.days >= 1 && obj.days <= 366) {
    return { ok: true, value: { days: obj.days } };
  }
  return { ok: false, error: "Invalid frequency" };
}

export async function setBillFrequency(
  merchantKey: string,
  frequency: FrequencyValue,
): Promise<{ error?: string }> {
  const user = await getRequestUser();
  if (!user) return { error: "Not authenticated" };
  if (typeof merchantKey !== "string" || !merchantKey || merchantKey.length > 256) {
    return { error: "Invalid merchant" };
  }
  const parsed = validateFrequency(frequency);
  if (!parsed.ok) return { error: parsed.error };

  const env = await getEnvAsync();
  try {
    await setRecurringFrequency(user.id, merchantKey, parsed.value, env);
    await invalidateRecurringCaches(user.id, env);
  } catch (err) {
    return { error: toUserMessage(err, APP_ERRORS.billSaveFailed) };
  }
  revalidatePath("/app/bills");
  revalidatePath("/app");
  return {};
}
