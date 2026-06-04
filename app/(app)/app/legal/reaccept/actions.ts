"use server";

import { redirect } from "next/navigation";
import { headers } from "next/headers";
import { createClient } from "@/lib/auth/server";
import { getEnvAsync } from "@/lib/cf-context";
import { auditAction, type AuditAction } from "@/lib/audit";
import { toUserMessage } from "@/lib/errors";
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
import { getStaleLegalDocs, type StoredLegalVersions, type LegalDocKey } from "@/lib/legal/reaccept";

/**
 * Re-stamp the user's acceptance of every legal document that is now on a newer
 * version than the one they previously accepted. Unlike the first-acceptance
 * paths (which COALESCE to preserve the original timestamp), re-acceptance
 * OVERWRITES the version / hash / timestamp / IP / UA on the profiles row — the
 * row reflects the *currently* accepted version, while the hash-chained
 * audit_log preserves the full acceptance history.
 *
 * Server-side enforcement of the re-accept checkbox: the durable write only
 * happens when the client sends `accepted === true`, mirroring
 * acceptOnboardingTerms. No-op (redirect home) if nothing is actually stale.
 */
export async function reacceptLegal(input: { accepted: boolean; ua?: string | null }) {
  if (input?.accepted !== true) {
    return { error: "Please accept the updated terms to continue." };
  }

  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/login");
  const env = await getEnvAsync();
  const db = env.DB_CORE;

  const stored = await db
    .prepare("SELECT terms_version, privacy_version, coach_agreement_version FROM profiles WHERE id = ? LIMIT 1")
    .bind(user.id)
    .first<StoredLegalVersions>();

  const stale = getStaleLegalDocs(stored ?? { terms_version: null, privacy_version: null, coach_agreement_version: null });
  if (stale.length === 0) redirect("/app");

  let ip: string | null = null;
  let ua: string | null = input.ua?.slice(0, 512) ?? null;
  try {
    const h = await headers();
    ip = h.get("cf-connecting-ip") ?? h.get("x-forwarded-for")?.split(",")[0]?.trim() ?? null;
    if (!ua) ua = h.get("user-agent")?.slice(0, 512) ?? null;
  } catch { /* no request context — ip/ua fall back to null */ }

  const now = new Date().toISOString();

  // Build the SET clause for exactly the stale documents.
  const meta: Record<LegalDocKey, { col: string; version: string; hash: string; action: AuditAction }> = {
    terms:          { col: "terms",           version: TERMS_VERSION,           hash: TERMS_CONTENT_HASH,           action: "legal.terms_accepted" },
    privacy:        { col: "privacy",         version: PRIVACY_VERSION,         hash: PRIVACY_CONTENT_HASH,         action: "legal.privacy_accepted" },
    coachAgreement: { col: "coach_agreement", version: COACH_AGREEMENT_VERSION, hash: COACH_AGREEMENT_CONTENT_HASH, action: "legal.coach_agreement_accepted" },
  };

  const sets: string[] = [];
  const binds: (string | null)[] = [];
  for (const key of stale) {
    const m = meta[key];
    sets.push(
      `${m.col}_accepted_at = ?, ${m.col}_version = ?, ${m.col}_content_hash = ?, ` +
      `${m.col}_accepted_ip = ?, ${m.col}_accepted_ua = ?`,
    );
    binds.push(now, m.version, m.hash, ip, ua);
  }

  try {
    await db
      .prepare(
        `UPDATE profiles SET ${sets.join(", ")}, ` +
        `updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?`,
      )
      .bind(...binds, user.id)
      .run();
  } catch (err) {
    return { error: toUserMessage(err) };
  }

  // Bust the cached profile so the middleware re-acceptance gate sees the new
  // version on the very next request (otherwise the 30s TTL re-redirects).
  try {
    await invalidateProfileCache(env.KV_CACHE, user.id);
  } catch { /* non-fatal — 30s TTL still resolves it */ }

  for (const key of stale) {
    const m = meta[key];
    void auditAction({
      userId:       user.id,
      action:       m.action,
      resourceType: "profile",
      resourceId:   user.id,
      success:      true,
      metadata:     { version: m.version, content_hash: m.hash, accepted_at: now, ip, ua, surface: "reaccept" },
    });
  }

  redirect("/app");
}
