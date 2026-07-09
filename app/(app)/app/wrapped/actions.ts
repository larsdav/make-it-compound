"use server";

import { revalidatePath } from "next/cache";
import { requireRequestUser } from "@/lib/auth/request-user";
import { getEnvAsync } from "@/lib/cf-context";
import { currentWrappedYear } from "@/lib/reports/annual";
import { createWrappedShare, revokeWrappedShare } from "@/lib/mutations";
import { logger } from "@/lib/log";

const log = logger.child({ module: "wrapped.share.actions" });

/**
 * Server Actions for the Wrapped public share link (growth WS-14 follow-on).
 * REST mirror: GET/POST/DELETE /api/wrapped/share — both call the shared
 * helpers in lib/mutations/wrapped-share.ts (frozen whitelist snapshot,
 * unguessable token, revocable; see that file for the privacy model).
 */

function validYear(year: number): boolean {
  return Number.isInteger(year) && year >= 2020 && year <= new Date().getUTCFullYear();
}

export async function createWrappedShareAction(
  year?: number,
): Promise<
  | { ok: true; url: string; createdAt: string }
  | { ok: false; error: string; code?: string }
> {
  const y = year ?? currentWrappedYear();
  if (!validYear(y)) return { ok: false, error: "Invalid year." };

  const user = await requireRequestUser();
  const env  = await getEnvAsync();

  try {
    const result = await createWrappedShare(env, user.id, y);
    if (result.status === "not_ready") {
      return {
        ok:    false,
        error: "Your Wrapped needs a few more months of activity before it can be shared.",
        code:  "wrapped_not_ready",
      };
    }
    revalidatePath("/app/wrapped");
    return { ok: true, url: result.share.url, createdAt: result.share.createdAt };
  } catch (err) {
    log.error("wrapped_share_create_failed", { userId: user.id, year: y, err });
    return { ok: false, error: "Something went wrong creating your share link. Please try again." };
  }
}

export async function revokeWrappedShareAction(
  year?: number,
): Promise<{ ok: true; revoked: boolean } | { ok: false; error: string }> {
  const y = year ?? currentWrappedYear();
  if (!validYear(y)) return { ok: false, error: "Invalid year." };

  const user = await requireRequestUser();
  const env  = await getEnvAsync();

  try {
    const revoked = await revokeWrappedShare(env, user.id, y);
    revalidatePath("/app/wrapped");
    return { ok: true, revoked };
  } catch (err) {
    log.error("wrapped_share_revoke_failed", { userId: user.id, year: y, err });
    return { ok: false, error: "Something went wrong turning off your share link. Please try again." };
  }
}
