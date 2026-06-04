/**
 * Public coach slug — drives /c/<slug> landing pages.
 *
 *   • Validation is strict: kebab-case, 3-32 chars, only [a-z0-9-].
 *   • Reserved words (login, signup, admin, api, etc.) are blocked so
 *     a coach can't squat on a path that conflicts with site routes.
 *   • Claim is single-attempt: once a slug is taken (anywhere, by any
 *     coach), nobody else can use it. Releasing a slug puts it back in
 *     the pool — there is no soft-reserve grace period.
 */

import { getEnvAsync } from "@/lib/cf-context";

export const SLUG_MIN_LENGTH = 3;
export const SLUG_MAX_LENGTH = 32;

// Routes / words that would conflict with public site paths or look weird.
const RESERVED_SLUGS = new Set([
  "admin", "api", "app", "auth", "blog", "book", "c", "claim", "coach",
  "coaches", "compound", "contact", "cookies", "courses", "dashboard",
  "disclaimer", "doc", "docs", "error", "find-a-coach", "for-coaches",
  "help", "home", "login", "logout", "me", "new", "pricing", "privacy",
  "resources", "settings", "signin", "signout", "signup", "studio",
  "support", "team", "terms", "test", "us", "verify",
]);

const SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{1,30}[a-z0-9]$/;

export interface SlugValidation {
  ok: boolean;
  error?: string;
}

/**
 * Pure validator. Use before any DB call.
 *
 * Note: rejects uppercase rather than silently lowercasing — surface the
 * error in the UI so the user understands the constraint, and so we never
 * write a different value than the one displayed.
 */
export function validateSlug(input: string): SlugValidation {
  const slug = input.trim();
  if (slug.length < SLUG_MIN_LENGTH) return { ok: false, error: `Slug must be at least ${SLUG_MIN_LENGTH} characters` };
  if (slug.length > SLUG_MAX_LENGTH) return { ok: false, error: `Slug must be at most ${SLUG_MAX_LENGTH} characters` };
  if (slug !== slug.toLowerCase())   return { ok: false, error: "Use lowercase only" };
  if (!SLUG_PATTERN.test(slug))      return { ok: false, error: "Use lowercase letters, numbers, and dashes only — start and end with a letter or number" };
  if (slug.includes("--"))           return { ok: false, error: "No double dashes" };
  if (RESERVED_SLUGS.has(slug))      return { ok: false, error: "That slug is reserved — pick another" };
  return { ok: true };
}

export interface PublicCoachLanding {
  coachId:        string;
  displayName:    string;
  shortBio:       string | null;
  bio:            string | null;
  website:        string | null;
  bookingUrl:     string | null;
  avatarR2Key:    string | null;
  specialties:    string[];
  connectionCode: string | null;
  acceptingClients: boolean;
}

/**
 * Public read — surfaces approved coaches only. Unclaimed slugs and
 * un-approved coaches return null (the page 404s, which also prevents
 * enumeration of pending applications). An approved coach who has PAUSED
 * acceptance is still returned, with `acceptingClients: false` — the landing
 * page renders a "not currently accepting clients" message instead of a bare
 * 404, so a shared link doesn't look broken.
 */
export async function getPublicCoachBySlug(slug: string): Promise<PublicCoachLanding | null> {
  const env = await getEnvAsync();
  const row = await env.DB_CORE
    .prepare(
      `SELECT cp.id, cp.display_name, cp.short_bio, cp.bio, cp.website,
              cp.booking_url, cp.avatar_r2_key, cp.specialties,
              cp.is_accepting_clients, cp.application_status,
              p.coach_connection_code
       FROM coach_profiles cp
       JOIN profiles p ON p.id = cp.id
       WHERE cp.public_slug = ? LIMIT 1`,
    )
    .bind(slug)
    .first<{
      id: string;
      display_name: string;
      short_bio: string | null;
      bio: string | null;
      website: string | null;
      booking_url: string | null;
      avatar_r2_key: string | null;
      specialties: string;
      is_accepting_clients: number;
      application_status: string;
      coach_connection_code: string | null;
    }>();
  if (!row) return null;
  if (row.application_status !== "approved") return null;

  let specialties: string[] = [];
  try { specialties = JSON.parse(row.specialties) as string[]; } catch { specialties = []; }

  return {
    coachId:        row.id,
    displayName:    row.display_name,
    shortBio:       row.short_bio,
    bio:            row.bio,
    website:        row.website,
    bookingUrl:     row.booking_url,
    avatarR2Key:    row.avatar_r2_key,
    specialties,
    connectionCode: row.coach_connection_code,
    acceptingClients: row.is_accepting_clients === 1,
  };
}

/** Coach claims a slug (or rejects with reason). */
export async function claimSlug(
  coachId: string,
  rawSlug: string,
): Promise<{ ok: boolean; slug?: string; error?: string }> {
  const v = validateSlug(rawSlug);
  if (!v.ok) return { ok: false, error: v.error };
  const slug = rawSlug.trim().toLowerCase();

  const env = await getEnvAsync();

  // Check if anyone (including the caller) holds this slug.
  const existing = await env.DB_CORE
    .prepare("SELECT id FROM coach_profiles WHERE public_slug = ? LIMIT 1")
    .bind(slug)
    .first<{ id: string }>();
  if (existing && existing.id !== coachId) {
    return { ok: false, error: "That slug is taken" };
  }

  try {
    await env.DB_CORE
      .prepare(
        "UPDATE coach_profiles SET public_slug = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?",
      )
      .bind(slug, coachId)
      .run();
  } catch (err) {
    const msg = err instanceof Error ? err.message : "claim_failed";
    // The partial unique index on public_slug catches the race between the
    // SELECT above and this UPDATE — translate the raw SQLite text into
    // something the UI can show without leaking schema details.
    if (/UNIQUE constraint failed/i.test(msg) || /unique/i.test(msg)) {
      return { ok: false, error: "That slug was just claimed by someone else" };
    }
    return { ok: false, error: "Could not claim slug" };
  }
  return { ok: true, slug };
}

/** Coach releases their slug — puts it back in the pool. */
export async function releaseSlug(coachId: string): Promise<{ ok: boolean }> {
  const env = await getEnvAsync();
  await env.DB_CORE
    .prepare("UPDATE coach_profiles SET public_slug = NULL WHERE id = ?")
    .bind(coachId)
    .run();
  return { ok: true };
}

/** For the coach to see what URL they have. */
export async function getSlugForCoach(coachId: string): Promise<string | null> {
  const env = await getEnvAsync();
  const row = await env.DB_CORE
    .prepare("SELECT public_slug FROM coach_profiles WHERE id = ? LIMIT 1")
    .bind(coachId)
    .first<{ public_slug: string | null }>();
  return row?.public_slug ?? null;
}
