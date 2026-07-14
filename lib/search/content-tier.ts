/**
 * Resolve the caller's CONTENT tier for the public marketing search surfaces
 * (/api/search + /api/search/answer). Extracted from app/api/search/route.ts
 * 2026-07-14 when the RAG answer route landed — both routes must gate premium
 * content identically.
 *
 * Signed-out callers are "free"; the admin check is the same two-signal rule
 * as isPlatformAdmin (role AND ADMIN_EMAIL), never role alone.
 */

import { getApiUser } from "@/lib/auth/api-user";
import type { CompoundEnv } from "@/lib/db/env";
import type { ContentTier } from "@/lib/ai/embeddings";

export async function resolveContentTier(env: CompoundEnv): Promise<ContentTier> {
  const user = await getApiUser();
  if (!user) return "free";

  const profile = await env.DB_CORE
    .prepare("SELECT role FROM profiles WHERE id = ? LIMIT 1")
    .bind(user.id)
    .first<{ role: string | null }>();

  if (profile?.role === "admin" && user.email === process.env.ADMIN_EMAIL) {
    return "admin";
  }
  if (profile?.role === "coach") {
    const coachSub = await env.DB_CORE
      .prepare("SELECT status FROM coach_subscriptions WHERE coach_id = ? LIMIT 1")
      .bind(user.id)
      .first<{ status: string }>();
    if (coachSub?.status === "active" || coachSub?.status === "trialing") return "coach";
  }
  const sub = await env.DB_CORE
    .prepare("SELECT status FROM subscriptions WHERE user_id = ? LIMIT 1")
    .bind(user.id)
    .first<{ status: string }>();
  if (sub?.status === "active" || sub?.status === "trialing") return "subscriber";

  return "free";
}
