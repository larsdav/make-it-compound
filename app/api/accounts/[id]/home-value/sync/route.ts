/**
 * POST /api/accounts/[id]/home-value/sync
 *
 * Manually refresh a linked property's AVM estimate now (instead of waiting for
 * the monthly cron). Re-sends the stored address to the provider, records a new
 * estimate row, and updates the balance UNLESS the user has set a manual
 * override (history still recorded). Rate-limited per user because each call
 * costs a provider lookup.
 *
 * Gated by HOME_VALUE_ENABLED (404 when off).
 */

import { type NextRequest } from "next/server";
import { z } from "zod";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { isPlusTier, PLUS_REQUIRED_CODE } from "@/lib/billing/tier";
import { unauthorized, badRequest, notFound, serverError, rateLimited, apiError } from "@/lib/api-error";
import { rateLimit } from "@/lib/rate-limit";
import { openWriteSession, flushBookmark } from "@/lib/db/server-session";
import { invalidateAccountsForUser } from "@/lib/accounts-cache";
import { logger } from "@/lib/log";
import { getHomeValueProvider, isHomeValueEnabled } from "@/lib/home-value";
import { homeValueErrorToResponse } from "@/lib/home-value/http";
import {
  dbGetHomeValueAddress,
  dbApplyHomeValueRefresh,
  dbGetLatestHomeValueEstimate,
} from "@/lib/mutations";

const log = logger.child({ module: "api.accounts.home-value.sync" });
const idSchema = z.string().uuid();

export async function POST(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  if (!isHomeValueEnabled()) return notFound();
  const user = await getApiUser();
  if (!user) return unauthorized();
  const { id } = await params;
  if (!idSchema.safeParse(id).success) return badRequest("Invalid id");

  // 5 manual refreshes / hour per user, per account — cheap-mash defense.
  const rl = rateLimit(`hv-sync:${user.id}:${id}`, 5, 60 * 60_000);
  if (!rl.allowed) return rateLimited(Math.ceil((rl.resetAt - Date.now()) / 1000));

  const env = await getEnvAsync();

  // Compound Plus gate — automatic valuation is a Plus feature (provider cost).
  if (!(await isPlusTier(user.id, env))) {
    return apiError(402, "Automatic home valuation is a Compound Plus feature.", { code: PLUS_REQUIRED_CODE });
  }

  const core = openWriteSession(env.DB_CORE);

  const address = await dbGetHomeValueAddress(core, user.id, id);
  if (!address) return notFound("Linked property account not found");

  const provider = getHomeValueProvider();
  let estimate;
  try {
    estimate = await provider.estimateByAddress({ line1: address });
  } catch (err) {
    log.warn("sync_estimate_failed", { userId: user.id, accountId: id, err });
    return homeValueErrorToResponse(err);
  }

  let balanceUpdated: boolean;
  try {
    balanceUpdated = await dbApplyHomeValueRefresh(core, user.id, id, estimate, provider.id, "manual_refresh");
  } catch (err) {
    log.error("sync_apply_failed", { userId: user.id, accountId: id, err });
    return serverError();
  }

  await invalidateAccountsForUser(user.id, env);
  const latest = await dbGetLatestHomeValueEstimate(core, user.id, id);
  await flushBookmark(core);
  return Response.json({
    balanceUpdated,
    skippedDueToOverride: !balanceUpdated,
    latestEstimate: latest,
  });
}
