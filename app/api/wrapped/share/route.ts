/**
 * GET/POST/DELETE /api/wrapped/share — REST mirror of the Wrapped share-link
 * Server Actions (app/(app)/app/wrapped/actions.ts); both call the shared
 * helpers in lib/mutations/wrapped-share.ts. This is the mobile surface for
 * the opt-in public Wrapped share link (growth WS-14 follow-on).
 *
 *   GET    ?year=  → { share: { url, year, createdAt } | null }
 *   POST   { year? } → { share } — idempotent while active (same URL comes
 *          back); after a revoke, mints a fresh token. Stable code on 409:
 *          `wrapped_not_ready` (< 3 active months — nothing worth sharing).
 *   DELETE ?year=  → { revoked } — stamps revoked_at; public page 404s.
 *
 * `year` defaults to currentWrappedYear (previous year through January).
 * Owner-only by construction: the verified caller's user_id scopes every
 * query. Privacy model (frozen whitelist snapshot, no dollar amounts):
 * lib/mutations/wrapped-share.ts.
 */

import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { unauthorized, badRequest, apiError, serverError } from "@/lib/api-error";
import { currentWrappedYear } from "@/lib/reports/annual";
import {
  getActiveWrappedShare,
  createWrappedShare,
  revokeWrappedShare,
} from "@/lib/mutations";
import type {
  WrappedShareStateResponse,
  WrappedShareRevokeResponse,
} from "@/schemas/api/responses";
import { logger } from "@/lib/log";

const log = logger.child({ module: "api.wrapped.share" });

const yearSchema = z.number().int().min(2020).max(2100);

/** Parse ?year= / body year with the shared default; null = invalid. */
function resolveYear(raw: unknown): number | null {
  if (raw === undefined || raw === null || raw === "") return currentWrappedYear();
  const n = typeof raw === "string" ? Number(raw) : raw;
  const parsed = yearSchema.safeParse(n);
  if (!parsed.success || parsed.data > new Date().getUTCFullYear()) return null;
  return parsed.data;
}

export async function GET(req: NextRequest) {
  const user = await getApiUser();
  if (!user) return unauthorized();

  const year = resolveYear(req.nextUrl.searchParams.get("year"));
  if (year === null) return badRequest("Invalid year");

  try {
    const env   = await getEnvAsync();
    const share = await getActiveWrappedShare(env, user.id, year);
    return NextResponse.json({
      share: share ? { url: share.url, year: share.year, createdAt: share.createdAt } : null,
    } satisfies WrappedShareStateResponse);
  } catch (err) {
    log.error("wrapped_share_get_failed", { userId: user.id, year, err });
    return serverError();
  }
}

export async function POST(req: NextRequest) {
  const user = await getApiUser();
  if (!user) return unauthorized();

  const body = await req.json().catch(() => ({}));
  const year = resolveYear((body as { year?: unknown }).year);
  if (year === null) return badRequest("Invalid year");

  try {
    const env    = await getEnvAsync();
    const result = await createWrappedShare(env, user.id, year);
    if (result.status === "not_ready") {
      return apiError(
        409,
        "Your Wrapped needs a few more months of activity before it can be shared.",
        { code: "wrapped_not_ready" },
      );
    }
    return NextResponse.json({
      share: {
        url:       result.share.url,
        year:      result.share.year,
        createdAt: result.share.createdAt,
      },
    } satisfies WrappedShareStateResponse);
  } catch (err) {
    log.error("wrapped_share_create_failed", { userId: user.id, year, err });
    return serverError();
  }
}

export async function DELETE(req: NextRequest) {
  const user = await getApiUser();
  if (!user) return unauthorized();

  const year = resolveYear(req.nextUrl.searchParams.get("year"));
  if (year === null) return badRequest("Invalid year");

  try {
    const env     = await getEnvAsync();
    const revoked = await revokeWrappedShare(env, user.id, year);
    return NextResponse.json({ revoked } satisfies WrappedShareRevokeResponse);
  } catch (err) {
    log.error("wrapped_share_revoke_failed", { userId: user.id, year, err });
    return serverError();
  }
}
