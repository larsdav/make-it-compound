"use server";

/**
 * Home-value (AVM) Server Actions — the web counterpart to the
 * /api/home-value + /api/accounts/[id]/home-value REST mirrors (mobile). Both
 * call the SAME shared helpers in lib/mutations/home-value + the same provider
 * abstraction, so the two clients never diverge.
 *
 * Gated by HOME_VALUE_ENABLED — returns { error } when off so the UI can hide
 * the affordance. Detail: specs/home-value-integration.md.
 */

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { auditAction } from "@/lib/audit";
import { detectUnauthorizedAccess } from "@/lib/anomaly";
import { toUserMessage } from "@/lib/errors";
import { requireRequestUser } from "@/lib/auth/request-user";
import { invalidateAccountsForUser } from "@/lib/accounts-cache";
import { uuid as uuidSchema } from "@/schemas/primitives";
import { flushBookmark } from "@/lib/db/server-session";
import { getHomeValueProvider, isHomeValueEnabled, HomeValueError } from "@/lib/home-value";
import {
  dbGetHomeValueLink,
  dbGetHomeValueAddress,
  dbLinkHomeValue,
  dbApplyHomeValueRefresh,
  dbSetHomeValueAutoSync,
  dbSetHomeValueManualOverride,
  dbDetachHomeValue,
} from "@/lib/mutations";
import { getDbs } from "./shared";

export type HomeValueAddressInput = {
  line1: string;
  city?: string;
  state?: string;
  postalCode?: string;
};

const addressSchema = z.object({
  line1:      z.string().trim().min(3).max(200),
  city:       z.string().trim().max(100).optional(),
  state:      z.string().trim().max(50).optional(),
  postalCode: z.string().trim().max(20).optional(),
});

/** Map a provider failure to a short user-facing message (no code slugs). */
function providerErrorMessage(err: unknown): string {
  if (err instanceof HomeValueError) {
    switch (err.category) {
      case "not_found":      return "We couldn't find a home value for that address.";
      case "invalid_request": return "That address doesn't look valid.";
      case "rate_limited":   return "Home value lookups are busy right now. Try again shortly.";
      default:               return "Home value lookups are temporarily unavailable.";
    }
  }
  return toUserMessage(err);
}

/**
 * Preview an estimate for an address without persisting — the user sees the
 * number before linking. Returns the estimate or an { error }.
 */
export async function previewHomeValue(input: HomeValueAddressInput) {
  if (!isHomeValueEnabled()) return { error: "Home value lookups aren't available." };
  const parsed = addressSchema.safeParse(input);
  if (!parsed.success) return { error: "Invalid address" };
  await requireRequestUser();

  const provider = getHomeValueProvider();
  try {
    const est = await provider.estimateByAddress(parsed.data);
    return {
      estimate: {
        valueCents: est.valueCents,
        rangeLowCents: est.rangeLowCents,
        rangeHighCents: est.rangeHighCents,
        confidence: est.confidence,
        asOf: est.asOf,
        provider: provider.id,
      },
    };
  } catch (err) {
    return { error: providerErrorMessage(err) };
  }
}

/** Link an address to a property account: estimate, persist, set balance, enable auto-sync. */
export async function linkHomeValue(accountId: string, input: HomeValueAddressInput) {
  if (!isHomeValueEnabled()) return { error: "Home value lookups aren't available." };
  if (!uuidSchema.safeParse(accountId).success) return { error: "Invalid id" };
  const parsed = addressSchema.safeParse(input);
  if (!parsed.success) return { error: "Invalid address" };

  const user = await requireRequestUser();
  const { core, env } = await getDbs();

  const link = await dbGetHomeValueLink(core as never, user.id, accountId);
  if (!link) {
    void detectUnauthorizedAccess({ requestingUserId: user.id, targetResourceId: accountId, resourceType: "account" });
    return { error: "Property account not found." };
  }

  const provider = getHomeValueProvider();
  let estimate;
  try {
    estimate = await provider.estimateByAddress(parsed.data);
  } catch (err) {
    return { error: providerErrorMessage(err) };
  }

  const { line1, city, state, postalCode } = parsed.data;
  const addressLine = [line1, city, state, postalCode].filter(Boolean).join(", ");
  try {
    const changed = await dbLinkHomeValue(core as never, user.id, accountId, addressLine, estimate, provider.id);
    if (changed === 0) return { error: "Property account not found." };
  } catch (err) {
    return { error: toUserMessage(err) };
  }

  void auditAction({
    userId: user.id, action: "account.update", resourceType: "account", resourceId: accountId,
    success: true, metadata: { homeValueLinked: true, provider: provider.id },
  });
  await invalidateAccountsForUser(user.id, env);
  await flushBookmark(core);
  revalidatePath("/app/accounts");
  return {};
}

/** Manually refresh a linked property's estimate now (respects manual override). */
export async function refreshHomeValue(accountId: string) {
  if (!isHomeValueEnabled()) return { error: "Home value lookups aren't available." };
  if (!uuidSchema.safeParse(accountId).success) return { error: "Invalid id" };
  const user = await requireRequestUser();
  const { core, env } = await getDbs();

  const address = await dbGetHomeValueAddress(core as never, user.id, accountId);
  if (!address) return { error: "Linked property account not found." };

  const provider = getHomeValueProvider();
  let estimate;
  try {
    estimate = await provider.estimateByAddress({ line1: address });
  } catch (err) {
    return { error: providerErrorMessage(err) };
  }

  let balanceUpdated: boolean;
  try {
    balanceUpdated = await dbApplyHomeValueRefresh(core as never, user.id, accountId, estimate, provider.id, "manual_refresh");
  } catch (err) {
    return { error: toUserMessage(err) };
  }
  await invalidateAccountsForUser(user.id, env);
  await flushBookmark(core);
  revalidatePath("/app/accounts");
  return { balanceUpdated, skippedDueToOverride: !balanceUpdated };
}

/** Toggle auto-sync and/or the manual-override flag on a linked property. */
export async function updateHomeValueSettings(
  accountId: string,
  settings: { autoSync?: boolean; manualOverride?: boolean },
) {
  if (!isHomeValueEnabled()) return { error: "Home value lookups aren't available." };
  if (!uuidSchema.safeParse(accountId).success) return { error: "Invalid id" };
  if (settings.autoSync === undefined && settings.manualOverride === undefined) {
    return { error: "Nothing to update" };
  }
  const user = await requireRequestUser();
  const { core, env } = await getDbs();

  let changed = 0;
  try {
    if (settings.autoSync !== undefined) {
      changed += await dbSetHomeValueAutoSync(core as never, user.id, accountId, settings.autoSync);
    }
    if (settings.manualOverride !== undefined) {
      changed += await dbSetHomeValueManualOverride(core as never, user.id, accountId, settings.manualOverride);
    }
  } catch (err) {
    return { error: toUserMessage(err) };
  }
  if (changed === 0) {
    void detectUnauthorizedAccess({ requestingUserId: user.id, targetResourceId: accountId, resourceType: "account" });
    return { error: "Linked property account not found." };
  }
  await invalidateAccountsForUser(user.id, env);
  await flushBookmark(core);
  revalidatePath("/app/accounts");
  return {};
}

/** Detach the home-value link (revert to a plain manual property; history kept). */
export async function detachHomeValue(accountId: string) {
  if (!isHomeValueEnabled()) return { error: "Home value lookups aren't available." };
  if (!uuidSchema.safeParse(accountId).success) return { error: "Invalid id" };
  const user = await requireRequestUser();
  const { core, env } = await getDbs();

  let changed: number;
  try {
    changed = await dbDetachHomeValue(core as never, user.id, accountId);
  } catch (err) {
    return { error: toUserMessage(err) };
  }
  if (changed === 0) {
    void detectUnauthorizedAccess({ requestingUserId: user.id, targetResourceId: accountId, resourceType: "account" });
    return { error: "Linked property account not found." };
  }
  void auditAction({
    userId: user.id, action: "account.update", resourceType: "account", resourceId: accountId,
    success: true, metadata: { homeValueDetached: true },
  });
  await invalidateAccountsForUser(user.id, env);
  await flushBookmark(core);
  revalidatePath("/app/accounts");
  return {};
}
