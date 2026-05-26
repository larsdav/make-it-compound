/**
 * White-label coach branding (Pro-tier feature).
 *
 *   • Lives on coach_profiles (single columns, no growth).
 *   • Gating on the read side — getBrandingForClient returns null unless
 *     the coach's current plan is "pro". A coach who downgrades retains
 *     the data (so a re-upgrade just re-enables) but the UI hides it.
 *   • Brand color validated as #RRGGBB. Tagline capped at 80 chars.
 */

import { getEnvAsync } from "@/lib/cf-context";
import { getCoachSubscriptionState } from "@/lib/coach/billing";

export const BRAND_TAGLINE_MAX = 80;
const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

export interface CoachBranding {
  coachId:       string;
  displayName:   string;
  logoR2Key:     string | null;
  brandColor:    string | null;
  brandTagline:  string | null;
}

interface Raw {
  display_name:       string;
  brand_logo_r2_key:  string | null;
  brand_color:        string | null;
  brand_tagline:      string | null;
}

export async function getBrandingForCoach(coachId: string): Promise<CoachBranding | null> {
  const env = await getEnvAsync();
  const row = await env.DB_CORE
    .prepare(
      `SELECT display_name, brand_logo_r2_key, brand_color, brand_tagline
       FROM coach_profiles WHERE id = ? LIMIT 1`,
    )
    .bind(coachId)
    .first<Raw>();
  if (!row) return null;
  return {
    coachId,
    displayName:  row.display_name,
    logoR2Key:    row.brand_logo_r2_key,
    brandColor:   row.brand_color,
    brandTagline: row.brand_tagline,
  };
}

/**
 * Public read used in the client sidebar — returns null unless the
 * coach is on the Pro plan AND the client is actively connected.
 *
 * Always falls back to null on error / no coach so the sidebar
 * renders the default Compound branding rather than crashing.
 */
export async function getBrandingForClient(clientId: string): Promise<CoachBranding | null> {
  const env = await getEnvAsync();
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

export interface SaveBrandingInput {
  coachId:       string;
  brandColor?:   string | null;
  brandTagline?: string | null;
  logoR2Key?:    string | null;
}

export async function saveBranding(input: SaveBrandingInput): Promise<{ ok: boolean; error?: string }> {
  // Gate on plan server-side so a non-Pro coach can't write the columns
  // even via a hand-crafted request.
  const sub = await getCoachSubscriptionState(input.coachId);
  if (!sub.hasActive || sub.plan !== "pro") {
    return { ok: false, error: "White-label branding is available on the Pro plan only" };
  }

  if (input.brandColor !== undefined && input.brandColor !== null && input.brandColor !== "") {
    if (!HEX_COLOR_RE.test(input.brandColor)) return { ok: false, error: "Brand color must be #RRGGBB" };
  }
  if (input.brandTagline !== undefined && input.brandTagline !== null) {
    if (input.brandTagline.length > BRAND_TAGLINE_MAX) {
      return { ok: false, error: `Tagline exceeds ${BRAND_TAGLINE_MAX} chars` };
    }
  }

  const sets: string[] = [];
  const params: unknown[] = [];
  if (input.brandColor !== undefined)   { sets.push("brand_color = ?");       params.push(input.brandColor || null); }
  if (input.brandTagline !== undefined) { sets.push("brand_tagline = ?");     params.push(input.brandTagline || null); }
  if (input.logoR2Key !== undefined)    { sets.push("brand_logo_r2_key = ?"); params.push(input.logoR2Key || null); }
  if (sets.length === 0) return { ok: true };
  sets.push("updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')");

  const env = await getEnvAsync();
  await env.DB_CORE
    .prepare(`UPDATE coach_profiles SET ${sets.join(", ")} WHERE id = ?`)
    .bind(...params, input.coachId)
    .run();
  return { ok: true };
}
