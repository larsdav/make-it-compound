/**
 * POST /api/coach/clients/[clientId]/session-prep
 *
 * AI pre-session prep for one client — headline, talking points, suggested
 * questions, and wins, grounded in the client's current-month transactions,
 * their budget-method setup, and the coach's last session note. Rendered in
 * the dashboard slide-over (complements the structured session-brief route).
 *
 * Sprint 3: generation is METHOD-AWARE — the route delegates to
 * generateSessionPrep (lib/ai/summaries), which resolves the client's budget
 * method and dispatches to that method's prompt template. The response
 * carries `method` so the slide-over can badge which framework the prep uses.
 *
 * Result cached in KV for 4 hours (`session-prep:{clientId}:{YYYYMM}`) — the
 * cache is shared across the client's coaches-of-record (in practice one),
 * keyed per month.
 *
 * Failure contract: when the model is unavailable / over budget / returns
 * unparseable output / the client's method has no generator, responds 503
 * `{ code: 'ai_unavailable' }` and the UI shows "Unable to generate prep"
 * with a retry.
 */

import { NextResponse } from "next/server";
import { z } from "zod";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { unauthorized, notFound, serverError, apiError } from "@/lib/api-error";
import { assertCoachAccess, logCoachAccess } from "@/lib/coach/access";
import { trackEvent } from "@/lib/analytics/events";
import {
  generateSessionPrep,
  MethodNotImplementedError,
  sessionPrepDataSchema,
} from "@/lib/ai/summaries";
import { BUDGET_METHODS } from "@/lib/budget-methods/types";
import { logger } from "@/lib/log";
import type { SessionPrepResponse } from "@/schemas/api/responses";

const log = logger.child({ module: "api.coach.session-prep" });

const CACHE_TTL_SECONDS = 4 * 60 * 60;

const cachedPrepSchema = sessionPrepDataSchema.extend({
  // Cached entries from before Sprint 3 have no method — treat as null.
  method: z.enum(BUDGET_METHODS).nullable().default(null),
});

export async function POST(
  _req: Request,
  ctx: { params: Promise<{ clientId: string }> },
) {
  const { clientId } = await ctx.params;
  const user = await getApiUser();
  if (!user) return unauthorized();

  const access = await assertCoachAccess(user.id, clientId);
  if (!access.ok || access.isAdminBypass) return notFound();

  try {
    const env = await getEnvAsync();
    const monthKey = new Date().toISOString().slice(0, 7).replace("-", "");
    const cacheKey = `session-prep:${clientId}:${monthKey}`;

    const cached = await env.KV_CACHE.get(cacheKey);
    if (cached) {
      try {
        const parsed = cachedPrepSchema.parse(JSON.parse(cached));
        trackEvent(env, "coach.session_prep_generated", {
          coach_id: user.id, client_id: clientId,
          method: parsed.method, success: true, was_cached: true,
        });
        const body: SessionPrepResponse = { ...parsed, fromCache: true };
        return NextResponse.json(body);
      } catch { /* stale/corrupt cache — fall through and regenerate */ }
    }

    let prep;
    try {
      prep = await generateSessionPrep(env, user.id, clientId);
    } catch (err) {
      if (err instanceof MethodNotImplementedError) {
        // Data-integrity signal — an unsupported value reached the resolver.
        // Grouped per method in Sentry (Gap 7).
        log.error("method_not_implemented", { clientId, method: err.method, err, fingerprint: ["method_not_implemented", err.method] });
        trackEvent(env, "coach.session_prep_generated", {
          coach_id: user.id, client_id: clientId,
          method: err.method, success: false, was_cached: false,
        });
        return apiError(503, "Unable to generate prep", { code: "ai_unavailable" });
      }
      throw err;
    }
    if (!prep) {
      trackEvent(env, "coach.session_prep_generated", {
        coach_id: user.id, client_id: clientId,
        method: null, success: false, was_cached: false,
      });
      return apiError(503, "Unable to generate prep", { code: "ai_unavailable" });
    }
    trackEvent(env, "coach.session_prep_generated", {
      coach_id: user.id, client_id: clientId,
      method: prep.method, success: true, was_cached: false,
    });

    await env.KV_CACHE.put(cacheKey, JSON.stringify(prep), { expirationTtl: CACHE_TTL_SECONDS });
    void logCoachAccess({
      coachId:    user.id,
      customerId: clientId,
      action:     "session_prep.generated",
      metadata:   { route: "api/coach/clients/[clientId]/session-prep" },
    });

    const body: SessionPrepResponse = { ...prep, fromCache: false };
    return NextResponse.json(body);
  } catch (err) {
    log.error("prep_failed", { coachId: user.id, clientId, err });
    return serverError();
  }
}
