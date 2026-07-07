/**
 * First-touch signup attribution (growth plan WS-1, docs/growth-plan.md).
 *
 * How the data flows:
 *   1. `AttributionCapture` (mounted in the marketing + auth layouts) writes
 *      the `mic_attrib` cookie on a visitor's FIRST qualifying touch — UTM
 *      params, ad click-id inference, external referrer host, landing path.
 *      Client-side by design: marketing HTML is edge-cached
 *      (docs/marketing-edge-cache.md), so middleware must not set per-visitor
 *      cookies on those routes.
 *   2. The signup form offers an optional "how did you hear about us" select;
 *      the signup server actions validate it against `HDYHAU_OPTIONS` and
 *      stash it in the HttpOnly `mic_signup_hdyhau` cookie (the invite-token
 *      cookie pattern) to survive the email confirmation round-trip.
 *   3. `completePostAuth` (lib/auth/post-login.ts) consumes both cookies ONCE,
 *      on first profile creation only, into the `signup_attribution` table
 *      (compound-core, migration 0117) and fires `signup_attributed`.
 *
 * PRIVACY: hostnames and allowlisted/sanitized tokens only — never a full
 * referrer URL (query strings can carry PII), never emails or IPs. The
 * `mic_attrib` cookie is client-writable, so `parseAttributionCookie` treats
 * it as untrusted input: everything is re-sanitized and length-capped before
 * it reaches D1 or analytics. Both cookies are disclosed on /cookies.
 */

export const ATTRIBUTION_COOKIE = "mic_attrib";
export const HDYHAU_COOKIE = "mic_signup_hdyhau";

/** 90 days — long enough to span a typical consider-then-signup journey. */
export const ATTRIBUTION_COOKIE_MAX_AGE_S = 60 * 60 * 24 * 90;
/** 7 days — covers the signup → email-confirmation round-trip with slack. */
export const HDYHAU_COOKIE_MAX_AGE_S = 60 * 60 * 24 * 7;

/** "How did you hear about us" — the only values the server ever accepts. */
export const HDYHAU_OPTIONS = [
  { value: "search", label: "Search engine (Google, Bing…)" },
  { value: "social", label: "Social media" },
  { value: "podcast_youtube", label: "Podcast or YouTube" },
  { value: "friend_family", label: "Friend or family member" },
  { value: "coach_advisor", label: "A financial coach or advisor" },
  { value: "article_blog", label: "Article or blog post" },
  { value: "other", label: "Other" },
] as const;

export type HdyhauValue = (typeof HDYHAU_OPTIONS)[number]["value"];

export function isHdyhauValue(v: string): v is HdyhauValue {
  return HDYHAU_OPTIONS.some((o) => o.value === v);
}

export interface FirstTouch {
  source: string | null;
  medium: string | null;
  campaign: string | null;
  referrerHost: string | null;
  landingPath: string | null;
  /** ISO timestamp of the first touch (set client-side). */
  firstTouchAt: string | null;
}

const MAX_LEN = 100;

/** Lowercase, strip everything outside a conservative token charset, cap. */
function sanitizeToken(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._/-]/g, "")
    .slice(0, MAX_LEN);
  return cleaned || null;
}

/** Hostname charset (allows dots, hyphens, and a port colon). */
function sanitizeHost(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9.:-]/g, "")
    .slice(0, MAX_LEN);
  return cleaned || null;
}

/** Ad click-id → inferred source/medium when no utm_source is present. */
const CLICK_ID_SOURCES: ReadonlyArray<readonly [param: string, source: string, medium: string]> = [
  ["gclid", "google", "cpc"],
  ["msclkid", "bing", "cpc"],
  ["fbclid", "facebook", "social"],
  ["ttclid", "tiktok", "social"],
];

/**
 * Build the first-touch record from the browser's landing context.
 *
 * Returns null on a signal-less direct visit ("first NON-direct touch"
 * model): setting nothing lets a later tagged or referred visit still claim
 * first touch, and keeps pure type-in traffic out of the data.
 */
export function buildFirstTouch(input: {
  /** window.location.search (leading "?" ok). */
  search: string;
  /** document.referrer ("" when none). */
  referrer: string;
  /** window.location.pathname. */
  path: string;
  /** window.location.host — referrals from ourselves don't count. */
  ownHost: string;
  now: Date;
}): FirstTouch | null {
  let params: URLSearchParams;
  try {
    params = new URLSearchParams(input.search);
  } catch {
    params = new URLSearchParams();
  }

  let source = sanitizeToken(params.get("utm_source"));
  let medium = sanitizeToken(params.get("utm_medium"));
  const campaign = sanitizeToken(params.get("utm_campaign"));

  if (!source) {
    for (const [param, s, m] of CLICK_ID_SOURCES) {
      if (params.get(param)) {
        source = s;
        medium = medium ?? m;
        break;
      }
    }
  }

  let referrerHost: string | null = null;
  if (input.referrer) {
    try {
      const host = new URL(input.referrer).host.toLowerCase();
      if (host && host !== input.ownHost.toLowerCase()) {
        referrerHost = sanitizeHost(host);
      }
    } catch {
      // Malformed referrer — ignore.
    }
  }

  if (!source && !referrerHost) return null;

  return {
    source,
    medium,
    campaign,
    referrerHost,
    landingPath: sanitizeToken(input.path) ?? "/",
    firstTouchAt: input.now.toISOString(),
  };
}

/** Compact single-letter keys keep the cookie well under 200 bytes. */
interface CookieShape {
  s?: string;
  m?: string;
  c?: string;
  r?: string;
  l?: string;
  t?: string;
}

export function serializeAttribution(ft: FirstTouch): string {
  const obj: CookieShape = {};
  if (ft.source) obj.s = ft.source;
  if (ft.medium) obj.m = ft.medium;
  if (ft.campaign) obj.c = ft.campaign;
  if (ft.referrerHost) obj.r = ft.referrerHost;
  if (ft.landingPath) obj.l = ft.landingPath;
  if (ft.firstTouchAt) obj.t = ft.firstTouchAt;
  return JSON.stringify(obj);
}

/**
 * Parse + re-validate the client-written cookie. The cookie is untrusted
 * (anything can write document.cookie), so every field is re-sanitized here
 * regardless of what the capture component wrote. Returns null when the
 * payload is malformed or carries no attribution signal.
 */
export function parseAttributionCookie(raw: string | undefined | null): FirstTouch | null {
  if (!raw) return null;
  let decoded = raw;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    // Not URI-encoded — use as-is.
  }
  try {
    const obj = JSON.parse(decoded) as Record<string, unknown>;
    const str = (v: unknown): string | null =>
      typeof v === "string" && v.length > 0 ? v.slice(0, MAX_LEN) : null;
    const rawTimestamp = str(obj.t);
    const parsedDate = rawTimestamp ? new Date(rawTimestamp) : null;
    const ft: FirstTouch = {
      source: sanitizeToken(str(obj.s)),
      medium: sanitizeToken(str(obj.m)),
      campaign: sanitizeToken(str(obj.c)),
      referrerHost: sanitizeHost(str(obj.r)),
      landingPath: sanitizeToken(str(obj.l)),
      firstTouchAt:
        parsedDate && !isNaN(parsedDate.getTime()) ? parsedDate.toISOString() : null,
    };
    if (!ft.source && !ft.referrerHost) return null;
    return ft;
  } catch {
    return null;
  }
}
