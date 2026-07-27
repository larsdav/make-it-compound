/**
 * User / profile / session types — derived from `profiles` in
 * src/db/schema/core.sql and the GET /api/mobile/boot response.
 */

/** profiles.role CHECK constraint (core.sql). Default is 'customer'.
 *  'user' and 'client' are legacy values still present in older rows. */
export type UserRole = "user" | "client" | "customer" | "coach" | "admin";

/** profiles.household_role CHECK constraint. */
export type HouseholdRole = "owner" | "member";

/** `user` object inside GET /api/mobile/boot. */
export interface BootUser {
  id:    string;
  email: string;
}

/** `profile` object inside GET /api/mobile/boot (null until first login
 *  completes profile provisioning). */
export interface BootProfile {
  fullName:              string | null;
  /** Relative path (`/api/r2/<key>`) — prefix with the API base URL. */
  avatarUrl:             string | null;
  onboardingCompletedAt: string | null;
  householdSize:         number | null;
  monthlyIncomeCents:    number | null;
}

import type { BootSubscription } from "./subscription";

/** Versioned legal document keys (lib/legal/reaccept.ts on the server). */
export type LegalDocKey = "terms" | "privacy" | "coachAgreement";

/** GET /api/mobile/boot — the app-launch snapshot. */
export interface MobileBootResponse {
  user:         BootUser;
  profile:      BootProfile | null;
  subscription: BootSubscription | null;
  /** Resolved feature tier (Compound Plus). Top-level (not on `subscription`)
   *  because a household member can inherit the owner's Plus tier while having
   *  no own subscription row. OPTIONAL so an app build shipped before the
   *  server deploy degrades gracefully (absent → treat as 'base'). Drives the
   *  mobile "Upgrade to Plus" affordance + Plus-feature visibility; the server
   *  still ENFORCES every Plus surface with a 402 `plus_required`. */
  planTier?:    "base" | "plus";
  /** Coach-side billing state — null for non-coaches. Drives the coach
   *  zone's lapsed-subscription banner (server still enforces limits). */
  coachSubscription: {
    status:      "trialing" | "active" | "past_due" | "cancelled" | "paused";
    trialEndsAt: string | null;
  } | null;
  /** Server-computed subscription gate (same `gateForApp` the web
   *  middleware runs). `redirect`/`block` means show the paywall. */
  gate:         "allow" | "redirect" | "block";
  gateReason:   string | null;
  gateRedirect: string | null;
  /** Coach-sponsored seat coverage (sponsored seats, 2026-06-12). Optional
   *  so app builds shipped before the server deploy degrade gracefully;
   *  null/absent = never sponsored. `covering` = passes the gate now. */
  sponsorship?: {
    status:    "active" | "revoked" | "lapsed";
    coachName: string | null;
    covering:  boolean;
  } | null;
  /** True when a household owner's granting sub covers this user (0149,
   *  additive-optional). Purchase surfaces hide themselves when covered so a
   *  bundled partner can't accidentally double-subscribe via IAP. */
  householdCovered?: boolean;
  /** Legal documents the user accepted on a now-superseded version — same
   *  staleness rule as the web middleware's /app/legal/reaccept gate. Non-
   *  empty means the client MUST block and re-accept via
   *  POST /api/legal/reaccept before showing product data. */
  staleLegalDocs: LegalDocKey[];
  unreadCount:  number;
  server: {
    /** ISO timestamp for clock-drift detection. */
    time: string;
  };
}

/** GET /api/mobile/version?platform=&version= — soft + hard upgrade gate.
 *  Public (works pre-login); KV-backed so values flip without a deploy. */
export interface MobileVersionResponse {
  minimum:         string;
  latest:          string;
  storeUrl:        string;
  /** True when the caller's ?version= is below `minimum` — hard block. */
  blocked:         boolean;
  /** True when below `latest` — soft nudge only. */
  updateAvailable: boolean;
  message?:        string;
  maintenance?:    true;
}
