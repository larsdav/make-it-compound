/**
 * Home-value linkage for a single property account.
 *
 *   GET    — current link state + latest estimate.
 *   POST   — link an address: fetch an AVM estimate, persist it, set the
 *            balance, enable auto-sync. Body: { line1, city?, state?, postalCode? }.
 *   PATCH  — toggle { autoSync?: boolean, manualOverride?: boolean }.
 *   DELETE — detach (revert to a plain manual property; history retained).
 *
 * Only manual property accounts (type='other', subtype='property') the caller
 * owns are eligible — enforced in the shared mutation helpers' WHERE clauses.
 * Gated by HOME_VALUE_ENABLED (404 when off). SQL shared with the web Server
 * Actions via lib/mutations/home-value.
 */

import { type NextRequest } from "next/server";
import { z } from "zod";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { isPlusTier, PLUS_REQUIRED_CODE } from "@/lib/billing/tier";
import { unauthorized, badRequest, notFound, serverError, apiError } from "@/lib/api-error";
import { openWriteSession, openReadSession, flushBookmark } from "@/lib/db/server-session";
import { invalidateAccountsForUser } from "@/lib/accounts-cache";
import { auditAction } from "@/lib/audit";
import { detectUnauthorizedAccess } from "@/lib/anomaly";
import { logger } from "@/lib/log";
import { getHomeValueProvider, isHomeValueEnabled } from "@/lib/home-value";
import { homeValueErrorToResponse } from "@/lib/home-value/http";
import { estimateByAddressCached } from "@/lib/home-value/cached-estimate";
import {
  dbGetHomeValueLink,
  dbLinkHomeValue,
  dbSetHomeValueAutoSync,
  dbSetHomeValueManualOverride,
  dbGetLatestHomeValueEstimate,
  dbDetachHomeValue,
} from "@/lib/mutations";
import type { HomeValueLinkResponse } from "@/schemas/api/responses";

const log = logger.child({ module: "api.accounts.home-value" });

const idSchema = z.string().uuid();
const addressSchema = z.object({
  line1:      z.string().trim().min(3).max(200),
  city:       z.string().trim().max(100).optional(),
  state:      z.string().trim().max(50).optional(),
  postalCode: z.string().trim().max(20).optional(),
});
const patchSchema = z
  .object({
    autoSync:       z.boolean().optional(),
    manualOverride: z.boolean().optional(),
  })
  .refine((b) => b.autoSync !== undefined || b.manualOverride !== undefined, {
    message: "Provide autoSync or manualOverride.",
  });

async function buildStatus(
  db: Parameters<typeof dbGetHomeValueLink>[0],
  userId: string,
  accountId: string,
): Promise<HomeValueLinkResponse | null> {
  const link = await dbGetHomeValueLink(db, userId, accountId);
  if (!link) return null;
  const latest = link.provider
    ? await dbGetLatestHomeValueEstimate(db, userId, accountId)
    : null;
  return {
    accountId,
    linked: link.provider != null,
    provider: link.provider,
    autoSync: link.autoSync,
    isManualOverride: link.isManualOverride,
    lastSyncedAt: link.lastSyncedAt,
    currentBalanceCents: link.currentBalanceCents,
    latestEstimate: latest
      ? {
          valueCents: latest.valueCents,
          rangeLowCents: latest.rangeLowCents,
          rangeHighCents: latest.rangeHighCents,
          confidence: latest.confidence,
          asOf: latest.asOf,
          provider: latest.provider,
        }
      : null,
  };
}

export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  if (!isHomeValueEnabled()) return notFound();
  const user = await getApiUser();
  if (!user) return unauthorized();
  const { id } = await params;
  if (!idSchema.safeParse(id).success) return badRequest("Invalid id");

  const env = await getEnvAsync();
  try {
    const core = await openReadSession(env.DB_CORE);
    const status = await buildStatus(core, user.id, id);
    if (!status) {
      void detectUnauthorizedAccess({ requestingUserId: user.id, targetResourceId: id, resourceType: "account" });
      return notFound("Property account not found");
    }
    return Response.json(status);
  } catch (err) {
    log.error("get_failed", { userId: user.id, accountId: id, err });
    return serverError();
  }
}

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  if (!isHomeValueEnabled()) return notFound();
  const user = await getApiUser();
  if (!user) return unauthorized();
  const { id } = await params;
  if (!idSchema.safeParse(id).success) return badRequest("Invalid id");

  let body: unknown;
  try { body = await req.json(); } catch { return badRequest("Invalid JSON"); }
  const parsed = addressSchema.safeParse(body);
  if (!parsed.success) return badRequest("Invalid address", parsed.error.flatten());

  const env = await getEnvAsync();

  // Compound Plus gate — automatic valuation is a Plus feature (provider cost).
  if (!(await isPlusTier(user.id, env))) {
    return apiError(402, "Automatic home valuation is a Compound Plus feature.", { code: PLUS_REQUIRED_CODE });
  }

  const core = openWriteSession(env.DB_CORE);

  // Confirm the account is an eligible property the user owns before paying for
  // a provider lookup.
  const link = await dbGetHomeValueLink(core, user.id, id);
  if (!link) {
    void detectUnauthorizedAccess({ requestingUserId: user.id, targetResourceId: id, resourceType: "account" });
    return notFound("Property account not found");
  }

  const provider = getHomeValueProvider();
  const { line1, city, state, postalCode } = parsed.data;
  let estimate;
  try {
    // Cached — this link almost always follows a POST /api/home-value/estimate
    // preview call (web or mobile) for this same address seconds ago.
    estimate = await estimateByAddressCached(env, { line1, city, state, postalCode });
  } catch (err) {
    log.warn("link_estimate_failed", { userId: user.id, accountId: id, err });
    return homeValueErrorToResponse(err);
  }

  const addressLine = [line1, city, state, postalCode].filter(Boolean).join(", ");
  try {
    const changed = await dbLinkHomeValue(core, user.id, id, addressLine, estimate, provider.id);
    if (changed === 0) return notFound("Property account not found");
  } catch (err) {
    log.error("link_failed", { userId: user.id, accountId: id, err });
    return serverError();
  }

  void auditAction({
    userId: user.id,
    action: "account.update",
    resourceType: "account",
    resourceId: id,
    success: true,
    metadata: { homeValueLinked: true, provider: provider.id },
  });
  await invalidateAccountsForUser(user.id, env);
  const status = await buildStatus(core, user.id, id);
  await flushBookmark(core);
  return Response.json(status, { status: 201 });
}

export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  if (!isHomeValueEnabled()) return notFound();
  const user = await getApiUser();
  if (!user) return unauthorized();
  const { id } = await params;
  if (!idSchema.safeParse(id).success) return badRequest("Invalid id");

  let body: unknown;
  try { body = await req.json(); } catch { return badRequest("Invalid JSON"); }
  const parsed = patchSchema.safeParse(body);
  if (!parsed.success) return badRequest("Invalid input", parsed.error.flatten());

  const env = await getEnvAsync();
  const core = openWriteSession(env.DB_CORE);
  try {
    let changed = 0;
    if (parsed.data.autoSync !== undefined) {
      changed += await dbSetHomeValueAutoSync(core, user.id, id, parsed.data.autoSync);
    }
    if (parsed.data.manualOverride !== undefined) {
      changed += await dbSetHomeValueManualOverride(core, user.id, id, parsed.data.manualOverride);
    }
    if (changed === 0) {
      void detectUnauthorizedAccess({ requestingUserId: user.id, targetResourceId: id, resourceType: "account" });
      return notFound("Linked property account not found");
    }
  } catch (err) {
    log.error("patch_failed", { userId: user.id, accountId: id, err });
    return serverError();
  }

  await invalidateAccountsForUser(user.id, env);
  const status = await buildStatus(core, user.id, id);
  await flushBookmark(core);
  return Response.json(status);
}

export async function DELETE(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  if (!isHomeValueEnabled()) return notFound();
  const user = await getApiUser();
  if (!user) return unauthorized();
  const { id } = await params;
  if (!idSchema.safeParse(id).success) return badRequest("Invalid id");

  const env = await getEnvAsync();
  const core = openWriteSession(env.DB_CORE);
  try {
    const changed = await dbDetachHomeValue(core, user.id, id);
    if (changed === 0) {
      void detectUnauthorizedAccess({ requestingUserId: user.id, targetResourceId: id, resourceType: "account" });
      return notFound("Linked property account not found");
    }
  } catch (err) {
    log.error("detach_failed", { userId: user.id, accountId: id, err });
    return serverError();
  }

  void auditAction({
    userId: user.id,
    action: "account.update",
    resourceType: "account",
    resourceId: id,
    success: true,
    metadata: { homeValueDetached: true },
  });
  await invalidateAccountsForUser(user.id, env);
  await flushBookmark(core);
  return Response.json({ ok: true });
}
