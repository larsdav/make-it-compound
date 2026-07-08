import { create } from "zustand";
import type { Session } from "@supabase/supabase-js";
import * as Sentry from "@sentry/react-native";
import type { MobileBootResponse } from "@compound/shared";
import { supabase } from "../lib/supabase";
import { clearStepUpToken } from "../lib/step-up-state";
import { clearPersistedCache } from "../lib/queryPersist";

interface AuthState {
  session: Session | null;
  /** Server-side boot snapshot (profile, subscription gate, role surface).
   *  null until the first /api/mobile/boot succeeds. */
  boot: MobileBootResponse | null;
  isLoading: boolean;
  /** True once the persisted session has been restored (or found absent).
   *  Layouts hold the splash screen until then. */
  isInitialized: boolean;
  /** True when the signed-in user may enter the coach zone. Derived from
   *  Supabase JWT app_metadata (same claim the web middleware gates on). */
  isCoach: boolean;
  /** True when the session has a verified TOTP factor but has NOT completed
   *  the challenge this session (JWT `aal1` + an enrolled factor). The auth
   *  gates hold such a session at /(auth)/mfa — the mobile mirror of the web
   *  middleware's aal1→/auth/mfa redirect. Without it an enrolled user signs
   *  in with just the magic link / password (the 2FA-bypass bug). */
  mfaRequired: boolean;
  /** True when a signed-in user has NO enrolled factor yet (MFA is mandatory —
   *  mirror of web `completePostAuth`'s no-factor→/auth/mfa/enroll redirect).
   *  The auth gates hold such a session at /(auth)/mfa-enroll. */
  mfaEnrollRequired: boolean;
  setSession: (session: Session | null) => void;
  setBoot: (boot: MobileBootResponse | null) => void;
  signOut: () => Promise<void>;
  initialize: () => Promise<void>;
}

/**
 * The server's coach gate (lib/middleware/auth.ts) checks the top-level
 * `role` claim inside the access token — not app_metadata. Decode the JWT
 * payload locally (display gating only; the server re-verifies every call).
 */
function deriveIsCoach(session: Session | null): boolean {
  const token = session?.access_token;
  if (!token) return false;
  const payload = token.split(".")[1];
  if (!payload) return false;
  try {
    const decoded = JSON.parse(
      globalThis.atob(payload.replace(/-/g, "+").replace(/_/g, "/")),
    ) as { role?: string };
    return decoded.role === "coach" || decoded.role === "admin";
  } catch {
    return false;
  }
}

/**
 * MFA is mandatory in production (mirror of the web `completePostAuth` gate);
 * dev/local builds skip it so test accounts can iterate without TOTP, exactly
 * like web's `ENVIRONMENT === "development"` bypass.
 */
const MFA_ENFORCED = process.env.EXPO_PUBLIC_ENV === "production";

/**
 * Resolve this session's MFA obligation — synchronous mirror of
 * `supabase.auth.mfa.getAuthenticatorAssuranceLevel()` (current level from the
 * JWT `aal` claim; a verified factor means the account's next level is aal2).
 * Done synchronously from the session object on purpose: calling an async
 * supabase method inside `onAuthStateChange` can deadlock the auth lock.
 *
 *   - `challenge`: enrolled but still aal1 → owes a 6-digit code this session.
 *   - `enroll`:    no factor yet → must set one up (MFA is mandatory).
 */
function deriveMfaState(session: Session | null): { challenge: boolean; enroll: boolean } {
  if (!session || !MFA_ENFORCED) return { challenge: false, enroll: false };
  const payload = session.access_token.split(".")[1];
  if (!payload) return { challenge: false, enroll: false };
  let aal: string | undefined;
  try {
    const decoded = JSON.parse(
      globalThis.atob(payload.replace(/-/g, "+").replace(/_/g, "/")),
    ) as { aal?: string };
    aal = decoded.aal;
  } catch {
    return { challenge: false, enroll: false };
  }
  if (aal === "aal2") return { challenge: false, enroll: false }; // fully satisfied
  const hasVerifiedFactor = (session.user.factors ?? []).some((f) => f.status === "verified");
  // Per-account enrollment exemption — mirror of web completePostAuth
  // (2026-07-07). `mfa_exempt: true` in Supabase app_metadata (service-role
  // writable only, never by the user) marks store-review/demo accounts that
  // cannot enroll TOTP. It skips ONLY forced enrollment: an exempt account
  // that HAS a verified factor still owes the challenge this session.
  const mfaExempt = session.user.app_metadata?.mfa_exempt === true;
  return { challenge: hasVerifiedFactor, enroll: !hasVerifiedFactor && !mfaExempt };
}

/**
 * Best-effort: tell the server to drop THIS install's push token so a device
 * the user just signed out of stops receiving their (financial) notifications,
 * and — on a shared/handed-down phone — the token is freed for the next user.
 * Defense-in-depth for the cross-user `device_tokens` leak; the authoritative
 * fix is the reassign-reap on POST /api/devices/register (a token is a
 * per-install id, so ownership is exclusive). MUST run BEFORE
 * supabase.auth.signOut — the DELETE needs the bearer.
 *
 * Mirrors registerForPushNotifications' platform branch so it targets the SAME
 * token that was registered: Android's device push token IS the FCM token, but
 * iOS registered the RN-Firebase FCM token (its raw APNs token is rejected by
 * FCM v1). Native modules are imported dynamically and every step is swallowed,
 * so this never loads native code in tests / Expo Go and never blocks sign-out.
 */
async function unregisterThisDeviceToken(): Promise<void> {
  try {
    const Constants = (await import("expo-constants")).default;
    if (Constants.appOwnership === "expo") return; // Expo Go: no native push
    const { Platform } = await import("react-native");
    let token: string | null;
    if (Platform.OS === "ios") {
      const { default: messaging } = await import("@react-native-firebase/messaging");
      token = await messaging().getToken();
    } else {
      const Notifications = await import("expo-notifications");
      token = (await Notifications.getDevicePushTokenAsync()).data as string;
    }
    if (!token) return;
    const { api } = await import("../lib/api");
    await api.devices.unregister(token);
  } catch {
    // Never block sign-out on push cleanup (offline, permission denied,
    // simulator, Expo Go, token rotation). The reassign-reap on the next
    // user's register is the backstop that closes the cross-user leak.
  }
}

export const useAuthStore = create<AuthState>((set) => ({
  session: null,
  boot: null,
  isLoading: false,
  isInitialized: false,
  isCoach: false,
  mfaRequired: false,
  mfaEnrollRequired: false,

  setSession: (session) => {
    const mfa = deriveMfaState(session);
    set({ session, isCoach: deriveIsCoach(session), mfaRequired: mfa.challenge, mfaEnrollRequired: mfa.enroll });
  },
  setBoot: (boot) => set({ boot }),

  initialize: async () => {
    set({ isLoading: true });
    try {
      const { data } = await supabase.auth.getSession();
      const mfa = deriveMfaState(data.session);
      set({
        session: data.session,
        isCoach: deriveIsCoach(data.session),
        mfaRequired: mfa.challenge,
        mfaEnrollRequired: mfa.enroll,
        isLoading: false,
        isInitialized: true,
      });
    } catch (err) {
      Sentry.captureException(err);
      set({
        session: null,
        isCoach: false,
        mfaRequired: false,
        mfaEnrollRequired: false,
        isLoading: false,
        isInitialized: true,
      });
    }
    supabase.auth.onAuthStateChange((_event, session) => {
      const mfa = deriveMfaState(session);
      set({ session, isCoach: deriveIsCoach(session), mfaRequired: mfa.challenge, mfaEnrollRequired: mfa.enroll });
    });
  },

  signOut: async () => {
    // Best-effort push-token cleanup BEFORE revoking the session — the
    // unregister DELETE needs the bearer, which is gone after signOut. Fully
    // self-contained + swallowed (see unregisterThisDeviceToken); never blocks.
    await unregisterThisDeviceToken();
    try {
      // scope "local" — sign out THIS device only. supabase-js defaults to
      // "global", which revokes every refresh token the user has (their web
      // sessions and any other phone). "Sign out everywhere else" is the
      // explicit Security-screen action (POST /api/sessions/revoke-others).
      await supabase.auth.signOut({ scope: "local" });
    } finally {
      clearStepUpToken();
      // Wipe the encrypted on-disk query cache so this account's financial data
      // never lingers after logout (the per-user buster blocks cross-user
      // restore; this is the privacy wipe on an explicit sign-out).
      clearPersistedCache();
      set({ session: null, boot: null, isCoach: false, mfaRequired: false, mfaEnrollRequired: false });
    }
  },
}));
