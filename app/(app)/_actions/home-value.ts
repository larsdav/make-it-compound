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
import { getEnvAsync } from "@/lib/cf-context";
import { isPlusTier } from "@/lib/billing/tier";
import { invalidateAccountsForUser } from "@/lib/accounts-cache";
import { uuid as uuidSchema } from "@/schemas/primitives";
import { flushBookmark } from "@/lib/db/server-session";
import { getHomeValueProvider, isHomeValueEnabled, HomeValueError } from "@/lib/home-value";
import { estimateByAddressCached } from "@/lib/home-value/cached-estimate";
import {
  dbCreateAccount,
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

/**
 * Automatic home valuation (AVM) is a Compound Plus feature — each lookup costs
 * a provider call, so the cost-bearing actions (preview/add/link/refresh) are
 * Plus-gated. Manual property accounts + manually-typed values stay free (Base).
 * Toggling settings / detaching a link is NOT gated (no provider cost, and a
 * downgraded user must still be able to turn auto-sync off / detach).
 */
const HOME_VALUE_PLUS_MSG = "Automatic home valuation is a Compound Plus feature — upgrade to track this home's value automatically.";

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
  const user = await requireRequestUser();
  const env = await getEnvAsync();
  if (!(await isPlusTier(user.id, env))) return { error: HOME_VALUE_PLUS_MSG, plusRequired: true };

  const provider = getHomeValueProvider();
  try {
    // Cached — this is the "preview" half of preview→add/link; a same-address
    // commit within the TTL reuses this lookup instead of paying for another.
    const est = await estimateByAddressCached(env, parsed.data);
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

/**
 * One-step "Add a home": create a manual property account seeded with a fresh
 * AVM estimate and enable auto-tracking — no manual amount, no buried subtype
 * picker. This is the dedicated home entry point (the generic Add-account form
 * no longer offers the 'property' subtype). Returns the new account id.
 */
export async function addHomeWithValue(input: { name: string } & HomeValueAddressInput) {
  if (!isHomeValueEnabled()) return { error: "Home value lookups aren't available." };
  const nameParsed = z.string().trim().min(1).max(100).safeParse(input.name);
  if (!nameParsed.success) return { error: "Give the home a name." };
  const parsed = addressSchema.safeParse(input);
  if (!parsed.success) return { error: "Enter the property address." };

  const user = await requireRequestUser();
  const { core, env } = await getDbs();
  if (!(await isPlusTier(user.id, env))) return { error: HOME_VALUE_PLUS_MSG, plusRequired: true };

  // Estimate FIRST — if the address can't be valued we create nothing (no
  // orphan account to clean up). Cached: this is almost always the same
  // address `previewHomeValue` just estimated seconds ago.
  const provider = getHomeValueProvider();
  let estimate;
  try {
    estimate = await estimateByAddressCached(env, parsed.data);
  } catch (err) {
    return { error: providerErrorMessage(err) };
  }

  let id: string;
  try {
    id = await dbCreateAccount(core as never, user.id, {
      name:                  nameParsed.data,
      institutionName:       "",
      mask:                  "",
      type:                  "other",
      subtype:               "property",
      currentBalanceCents:   estimate.valueCents,
      availableBalanceCents: null,
    });
  } catch (err) {
    return { error: toUserMessage(err) };
  }

  const { line1, city, state, postalCode } = parsed.data;
  const addressLine = [line1, city, state, postalCode].filter(Boolean).join(", ");
  try {
    await dbLinkHomeValue(core as never, user.id, id, addressLine, estimate, provider.id);
  } catch (err) {
    // The account exists with the estimated value; only the tracking link
    // failed. Surface it — the user can enable tracking from the row.
    return { error: toUserMessage(err) };
  }

  void auditAction({
    userId: user.id, action: "account.create", resourceType: "account", resourceId: id,
    success: true, metadata: { homeValueLinked: true, provider: provider.id },
  });
  await invalidateAccountsForUser(user.id, env);
  await flushBookmark(core);
  revalidatePath("/app/accounts");
  return { id };
}

/** Link an address to a property account: estimate, persist, set balance, enable auto-sync. */
export async function linkHomeValue(accountId: string, input: HomeValueAddressInput) {
  if (!isHomeValueEnabled()) return { error: "Home value lookups aren't available." };
  if (!uuidSchema.safeParse(accountId).success) return { error: "Invalid id" };
  const parsed = addressSchema.safeParse(input);
  if (!parsed.success) return { error: "Invalid address" };

  const user = await requireRequestUser();
  const { core, env } = await getDbs();
  if (!(await isPlusTier(user.id, env))) return { error: HOME_VALUE_PLUS_MSG, plusRequired: true };

  const link = await dbGetHomeValueLink(core as never, user.id, accountId);
  if (!link) {
    void detectUnauthorizedAccess({ requestingUserId: user.id, targetResourceId: accountId, resourceType: "account" });
    return { error: "Property account not found." };
  }

  // Cached: "Change address" / first-time link is almost always preceded by a
  // previewHomeValue call for this same address seconds ago.
  const provider = getHomeValueProvider();
  let estimate;
  try {
    estimate = await estimateByAddressCached(env, parsed.data);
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
  if (!(await isPlusTier(user.id, env))) return { error: HOME_VALUE_PLUS_MSG, plusRequired: true };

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
