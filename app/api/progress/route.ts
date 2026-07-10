/**
 * GET /api/progress — the Progress surface: weekly health-score trend,
 * tolerance-banded streaks (green weeks, months under budget), recent wins,
 * and the badge shelf.
 *
 * REST mirror of the web /app/progress server page — both call
 * lib/progress.getProgressForUser (KV-cached 6h), per the shared-helper
 * mirror contract in specs/mobile-and-api.md. Badge evaluation/granting
 * happens inside the helper on cache miss.
 */

import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { unauthorized } from "@/lib/api-error";
import { jsonPrivate } from "@/lib/http-cache";
import { getProgressForUser } from "@/lib/progress";
import type { ProgressResponse } from "@/schemas/api/responses";

export async function GET() {
  const user = await getApiUser();
  if (!user) return unauthorized();

  const env  = await getEnvAsync();
  const data = await getProgressForUser(user.id, env);

  // Reflective surface on a 6h server cache — short client freshness is fine.
  return jsonPrivate(data satisfies ProgressResponse, {
    maxAge: 300,
    staleWhileRevalidate: 3600,
  });
}
