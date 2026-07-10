/**
 * POST /api/home-value/estimate
 *
 * Preview an automated home-value estimate (AVM) for an address WITHOUT
 * persisting anything — so the user sees the number before deciding to link it
 * to a property account. Nothing is written; linking happens via
 * POST /api/accounts/[id]/home-value.
 *
 * Gated by HOME_VALUE_ENABLED (returns 404 when off — anti-enumeration). Rate
 * limited per user + IP because each call costs a provider lookup.
 *
 * Body: { line1, city?, state?, postalCode? }
 */

import { type NextRequest } from "next/server";
import { z } from "zod";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { isPlusTier, PLUS_REQUIRED_CODE } from "@/lib/billing/tier";
import { unauthorized, badRequest, notFound, rateLimited, apiError } from "@/lib/api-error";
import { rateLimit } from "@/lib/rate-limit";
import { logger } from "@/lib/log";
import { getHomeValueProvider, isHomeValueEnabled } from "@/lib/home-value";
import { homeValueErrorToResponse } from "@/lib/home-value/http";
import { estimateByAddressCached } from "@/lib/home-value/cached-estimate";
import type { HomeValueEstimateResponse } from "@/schemas/api/responses";

const log = logger.child({ module: "api.home-value.estimate" });

const addressSchema = z.object({
  line1:      z.string().trim().min(3).max(200),
  city:       z.string().trim().max(100).optional(),
  state:      z.string().trim().max(50).optional(),
  postalCode: z.string().trim().max(20).optional(),
});

function getIp(req: NextRequest): string {
  return (
    req.headers.get("cf-connecting-ip") ??
    req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ??
    "unknown"
  );
}

export async function POST(req: NextRequest) {
  if (!isHomeValueEnabled()) return notFound();

  const user = await getApiUser();
  if (!user) return unauthorized();

  // Compound Plus gate — automatic home valuation (AVM) is a Plus feature; each
  // call costs a provider lookup. Manual property values stay free (Base).
  const env = await getEnvAsync();
  if (!(await isPlusTier(user.id, env))) {
    return apiError(402, "Automatic home valuation is a Compound Plus feature.", { code: PLUS_REQUIRED_CODE });
  }

  // 10 previews / 5 min per user, plus a coarser IP guard.
  const userRl = rateLimit(`hv-estimate:user:${user.id}`, 10, 5 * 60_000);
  if (!userRl.allowed) return rateLimited(Math.ceil((userRl.resetAt - Date.now()) / 1000));
  const ipRl = rateLimit(`hv-estimate:ip:${getIp(req)}`, 20, 5 * 60_000);
  if (!ipRl.allowed) return rateLimited(Math.ceil((ipRl.resetAt - Date.now()) / 1000));

  let body: unknown;
  try { body = await req.json(); } catch { return badRequest("Invalid JSON"); }
  const parsed = addressSchema.safeParse(body);
  if (!parsed.success) return badRequest("Invalid address", parsed.error.flatten());

  const provider = getHomeValueProvider();
  try {
    // Cached — this is the preview half of preview→add/link; a same-address
    // commit within the TTL (either client) reuses this lookup.
    const estimate = await estimateByAddressCached(env, parsed.data);
    const resBody: HomeValueEstimateResponse = {
      estimate: {
        valueCents:     estimate.valueCents,
        rangeLowCents:  estimate.rangeLowCents,
        rangeHighCents: estimate.rangeHighCents,
        confidence:     estimate.confidence,
        asOf:           estimate.asOf,
        provider:       provider.id,
      },
    };
    return Response.json(resBody);
  } catch (err) {
    log.warn("estimate_failed", { userId: user.id, err });
    return homeValueErrorToResponse(err);
  }
}
