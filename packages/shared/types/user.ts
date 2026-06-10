/**
 * User / profile / session types — derived from `profiles` in
 * src/db/schema/core.sql and the GET /api/mobile/boot response.
 */

/** profiles.role CHECK constraint (core.sql). Default is 'customer'.
 *  'user' and 'client' are legacy values still present in older rows. */
export type UserRole = "user" | "client" | "customer" | "coach" | "admin";

/** profiles.household_role CHECK constraint. */
export type HouseholdRole = "owner" | "member";

/** profiles.status CHECK constraint. */
export type ProfileStatus = "invited" | "active" | "paused";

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

/** GET /api/mobile/boot — the app-launch snapshot. */
export interface MobileBootResponse {
  user:         BootUser;
  profile:      BootProfile | null;
  subscription: BootSubscription | null;
  /** Server-computed subscription gate (same `gateForApp` the web
   *  middleware runs). `redirect`/`block` means show the paywall. */
  gate:         "allow" | "redirect" | "block";
  gateReason:   string | null;
  gateRedirect: string | null;
  unreadCount:  number;
  server: {
    /** ISO timestamp for clock-drift detection. */
    time: string;
  };
}

/** GET /api/mobile/version — minimum-supported-version gate. */
export interface MobileVersionResponse {
  ios:     { minimum: string; latest: string } | null;
  android: { minimum: string; latest: string } | null;
}
