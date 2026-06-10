/**
 * Durable re-acceptance write — the single implementation behind the web
 * `reacceptLegal` Server Action and the mobile `POST /api/legal/reaccept`
 * mirror, so version/hash stamping, profile-cache busting, and audit events
 * can never drift between the two clients.
 *
 * Re-acceptance OVERWRITES the version / hash / timestamp / IP / UA on the
 * profiles row (unlike first acceptance, which preserves the original
 * timestamp) — the row reflects the *currently* accepted version, while the
 * hash-chained audit_log preserves the full acceptance history.
 */

import { getEnvAsync } from "@/lib/cf-context";
import { auditAction, type AuditAction } from "@/lib/audit";
import { invalidateProfileCache } from "@/lib/subscription";
import {
  TERMS_VERSION,
  PRIVACY_VERSION,
  COACH_AGREEMENT_VERSION,
} from "@/lib/legal/versions";
import {
  TERMS_CONTENT_HASH,
  PRIVACY_CONTENT_HASH,
  COACH_AGREEMENT_CONTENT_HASH,
} from "@/lib/legal/content";
import {
  getStaleLegalDocs,
  type StoredLegalVersions,
  type LegalDocKey,
} from "@/lib/legal/reaccept";

const META: Record<LegalDocKey, { col: string; version: string; hash: string; action: AuditAction }> = {
  terms:          { col: "terms",           version: TERMS_VERSION,           hash: TERMS_CONTENT_HASH,           action: "legal.terms_accepted" },
  privacy:        { col: "privacy",         version: PRIVACY_VERSION,         hash: PRIVACY_CONTENT_HASH,         action: "legal.privacy_accepted" },
  coachAgreement: { col: "coach_agreement", version: COACH_AGREEMENT_VERSION, hash: COACH_AGREEMENT_CONTENT_HASH, action: "legal.coach_agreement_accepted" },
};

export type ReacceptResult =
  | { ok: true; stale: LegalDocKey[] } // stale = what was re-stamped ([] = nothing was stale)
  | { ok: false };

/** Re-stamp every stale legal doc for `userId`. Caller has already verified
 *  the user ticked the accept checkbox. Throws nothing — returns ok:false on
 *  write failure so each surface picks its own error copy. */
export async function reacceptStaleLegalDocs(
  userId: string,
  ctx: { ip: string | null; ua: string | null; surface: "reaccept" | "mobile" },
): Promise<ReacceptResult> {
  const env = await getEnvAsync();
  const db = env.DB_CORE;

  const stored = await db
    .prepare("SELECT terms_version, privacy_version, coach_agreement_version FROM profiles WHERE id = ? LIMIT 1")
    .bind(userId)
    .first<StoredLegalVersions>();

  const stale = getStaleLegalDocs(
    stored ?? { terms_version: null, privacy_version: null, coach_agreement_version: null },
  );
  if (stale.length === 0) return { ok: true, stale: [] };

  const now = new Date().toISOString();
  const ua = ctx.ua?.slice(0, 512) ?? null;

  const sets: string[] = [];
  const binds: (string | null)[] = [];
  for (const key of stale) {
    const m = META[key];
    sets.push(
      `${m.col}_accepted_at = ?, ${m.col}_version = ?, ${m.col}_content_hash = ?, ` +
      `${m.col}_accepted_ip = ?, ${m.col}_accepted_ua = ?`,
    );
    binds.push(now, m.version, m.hash, ctx.ip, ua);
  }

  try {
    await db
      .prepare(
        `UPDATE profiles SET ${sets.join(", ")}, ` +
        `updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?`,
      )
      .bind(...binds, userId)
      .run();
  } catch {
    return { ok: false };
  }

  // Bust the cached profile so the middleware re-acceptance gate sees the new
  // version on the very next request (otherwise the TTL re-redirects).
  try {
    await invalidateProfileCache(env.KV_CACHE, userId);
  } catch { /* non-fatal — TTL still resolves it */ }

  for (const key of stale) {
    const m = META[key];
    void auditAction({
      userId,
      action:       m.action,
      resourceType: "profile",
      resourceId:   userId,
      success:      true,
      metadata:     { version: m.version, content_hash: m.hash, accepted_at: now, ip: ctx.ip, ua, surface: ctx.surface },
    });
  }

  return { ok: true, stale };
}
