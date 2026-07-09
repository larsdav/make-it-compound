/**
 * White-label coach branding (Pro-tier feature).
 *
 *   • Lives on coach_profiles (single columns, no growth).
 *   • Gating on the read side — getBrandingForClient returns null unless
 *     the coach's current plan is "pro". A coach who downgrades retains
 *     the data (so a re-upgrade just re-enables) but the UI hides it.
 *   • Logo + tagline only. The full-app brand-color repaint was removed in
 *     migration 0081 (it turned a connected client's whole portal an off-brand
 *     color via the --brand-accent CSS var — too much blast radius for a
 *     cosmetic feature). Tagline capped at 80 chars.
 */

import { getEnvAsync } from "@/lib/cf-context";
import { getCoachSubscriptionState } from "@/lib/coach/billing";
import { isPlatformAdminById } from "@/lib/auth/require-admin";

export const BRAND_TAGLINE_MAX = 80;

export interface CoachBranding {
  coachId:       string;
  displayName:   string;
  logoR2Key:     string | null;
  brandTagline:  string | null;
}

interface Raw {
  display_name:       string;
  brand_logo_r2_key:  string | null;
  brand_tagline:      string | null;
}

export async function getBrandingForCoach(coachId: string): Promise<CoachBranding | null> {
  const env = await getEnvAsync();
  const row = await env.DB_CORE
    .prepare(
      `SELECT display_name, brand_logo_r2_key, brand_tagline
       FROM coach_profiles WHERE id = ? LIMIT 1`,
    )
    .bind(coachId)
    .first<Raw>();
  if (!row) return null;
  return {
    coachId,
    displayName:  row.display_name,
    logoR2Key:    row.brand_logo_r2_key,
    brandTagline: row.brand_tagline,
  };
}

// Branding feeds only the client sidebar subtitle — purely cosmetic — so a
// 5-minute KV cache (incl. the common negative result) is safe. The per-client
// connect/disconnect paths bust the key via invalidateBrandingForClient(); the
// TTL is the safety net for coach-side changes (plan up/downgrade, tagline
// edits) which we don't bother fanning out to every connected client.
const BRANDING_CACHE_TTL = 300; // seconds
function brandingClientCacheKey(clientId: string): string {
  return `branding:client:${clientId}`;
}

/**
 * Public read used in the client sidebar — returns null unless the
 * coach is on the Pro plan AND the client is actively connected.
 *
 * KV-cached (negative results included) so the common no-coach user skips
 * the coach_connections lookup on every portal load. Always falls back to
 * null on error / no coach so the sidebar renders the default Compound
 * branding rather than crashing.
 */
export async function getBrandingForClient(clientId: string): Promise<CoachBranding | null> {
  const env = await getEnvAsync();
  const cacheKey = brandingClientCacheKey(clientId);

  const cached = await env.KV_CACHE
    .get(cacheKey, "json")
    .catch(() => null) as { b: CoachBranding | null } | null;
  if (cached) return cached.b;

  const result = await computeBrandingForClient(clientId, env);
  void env.KV_CACHE
    .put(cacheKey, JSON.stringify({ b: result }), { expirationTtl: BRANDING_CACHE_TTL })
    .catch(() => undefined);
  return result;
}

async function computeBrandingForClient(
  clientId: string,
  env:      Awaited<ReturnType<typeof getEnvAsync>>,
): Promise<CoachBranding | null> {
  const conn = await env.DB_CORE
    .prepare(
      `SELECT coach_id FROM coach_connections
       WHERE customer_id = ? AND status = 'active' LIMIT 1`,
    )
    .bind(clientId)
    .first<{ coach_id: string }>();
  if (!conn) return null;

  const sub = await getCoachSubscriptionState(conn.coach_id);
  if (!sub.hasActive || sub.plan !== "pro") return null;

  return getBrandingForCoach(conn.coach_id);
}

/**
 * Drop the cached branding for a client. Call from the coach connect /
 * disconnect paths so "Coached by …" appears/disappears promptly instead of
 * waiting out the 5-minute TTL.
 */
export async function invalidateBrandingForClient(clientId: string): Promise<void> {
  try {
    const env = await getEnvAsync();
    await env.KV_CACHE.delete(brandingClientCacheKey(clientId));
  } catch {
    // Non-fatal — the 5-minute TTL flushes it regardless.
  }
}

export interface SaveBrandingInput {
  coachId:       string;
  brandTagline?: string | null;
  logoR2Key?:    string | null;
}

export async function saveBranding(input: SaveBrandingInput): Promise<{ ok: boolean; error?: string }> {
  const env = await getEnvAsync();

  // Gate on plan server-side so a non-Pro coach can't write the columns
  // even via a hand-crafted request. Founder admin bypass (isPlatformAdminById)
  // — same invariant as the other coach-gate bypasses; only consulted when the
  // plan check would otherwise deny, fails closed on error.
  const sub = await getCoachSubscriptionState(input.coachId);
  if (!sub.hasActive || sub.plan !== "pro") {
    if (!(await isPlatformAdminById(input.coachId, env).catch(() => false))) {
      return { ok: false, error: "White-label branding is available on the Pro plan only" };
    }
  }

  if (input.brandTagline !== undefined && input.brandTagline !== null) {
    if (input.brandTagline.length > BRAND_TAGLINE_MAX) {
      return { ok: false, error: `Tagline exceeds ${BRAND_TAGLINE_MAX} chars` };
    }
  }

  const sets: string[] = [];
  const params: unknown[] = [];
  if (input.brandTagline !== undefined) { sets.push("brand_tagline = ?");     params.push(input.brandTagline || null); }
  if (input.logoR2Key !== undefined)    { sets.push("brand_logo_r2_key = ?"); params.push(input.logoR2Key || null); }
  if (sets.length === 0) return { ok: true };
  sets.push("updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')");

  await env.DB_CORE
    .prepare(`UPDATE coach_profiles SET ${sets.join(", ")} WHERE id = ?`)
    .bind(...params, input.coachId)
    .run();
  return { ok: true };
}
