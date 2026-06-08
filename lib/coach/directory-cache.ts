/**
 * Shared cache key + invalidation for the in-app coach directory
 * (GET /api/coaches/directory).
 *
 * The directory payload is NON-personalized (first name + last initial,
 * public bio, public avatar), so a given (specialty, cursor, limit) page is
 * identical for every subscribed user. We cache the computed page in KV for
 * ~10min, shared across all callers, so one D1 scan serves everyone.
 *
 * Invalidation: any change that alters which coaches appear or their order —
 * an application being approved, or a coach toggling `is_accepting_clients` —
 * must call invalidateCoachDirectoryCache(). The prefix covers every cached
 * (specialty, cursor) combination.
 */

import type { CompoundEnv } from "@/lib/db/env";
import { CacheService } from "@/lib/db/cache-service";
import { logger } from "@/lib/log";

const log = logger.child({ module: "coach.directory-cache" });

const PREFIX = "coach-directory:";

/** KV key for one directory page. */
export function coachDirectoryCacheKey(
  specialty: string | undefined,
  cursor:    string | undefined,
  limit:     number,
): string {
  return `${PREFIX}${specialty ?? "all"}:${cursor ?? "first"}:${limit}`;
}

/** Drop every cached directory page. Cheap; bounded by KV list page size. */
export async function invalidateCoachDirectoryCache(env: CompoundEnv): Promise<void> {
  try {
    const deleted = await new CacheService(env.KV_CACHE).deletePrefix(PREFIX);
    log.info("coach_directory_cache_invalidated", { deleted });
  } catch {
    // Non-fatal — entries TTL out within ~11min regardless.
  }
}
