/**
 * Auth store state transitions, including the coach-role derivation from
 * the access token's top-level `role` claim (the claim the server's
 * middleware gates on).
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Session } from "@supabase/supabase-js";

import { useAuthStore } from "../../stores/auth";

const signOutMock = vi.fn().mockResolvedValue({ error: null });
vi.mock("@sentry/react-native", () => ({ captureException: vi.fn() }));
// queryPersist pulls in react-native-mmkv (a native Nitro module) — mock it so
// the node test never loads RN's Flow-typed source.
vi.mock("../../lib/queryPersist", () => ({ clearPersistedCache: vi.fn() }));
vi.mock("../../lib/supabase", () => ({
  supabase: {
    auth: {
      signOut: (...args: unknown[]) => signOutMock(...args),
      getSession: vi.fn().mockResolvedValue({ data: { session: null } }),
      onAuthStateChange: vi.fn(),
    },
  },
}));

// signOut now best-effort unregisters THIS device's push token before revoking
// the session (closes the shared-device cross-user leak). Mock the API client
// plus the native modules its token lookup dynamically imports, so the node
// test never loads RN/Expo native source (per the vitest config). Platform is
// "android", whose device push token IS the FCM token (expo-notifications).
const unregisterMock = vi.fn().mockResolvedValue({ ok: true });
const getDevicePushTokenMock = vi.fn().mockResolvedValue({ data: "fcm-token-xyz" });
vi.mock("../../lib/api", () => ({
  api: { devices: { unregister: (...args: unknown[]) => unregisterMock(...args) } },
}));
vi.mock("expo-constants", () => ({ default: { appOwnership: null } }));
vi.mock("react-native", () => ({ Platform: { OS: "android" } }));
vi.mock("expo-notifications", () => ({
  getDevicePushTokenAsync: (...args: unknown[]) => getDevicePushTokenMock(...args),
}));

/** Unsigned JWT with the given payload — deriveIsCoach only base64-decodes. */
function tokenWithPayload(payload: Record<string, unknown>): string {
  const b64 = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `header.${b64}.sig`;
}

function sessionWithRole(role?: string): Session {
  return {
    access_token: tokenWithPayload(role ? { role } : {}),
    refresh_token: "r",
    expires_in: 3600,
    token_type: "bearer",
    user: { id: "u1" },
  } as Session;
}

beforeEach(() => {
  useAuthStore.setState({
    session: null,
    boot: null,
    isLoading: false,
    isInitialized: false,
    isCoach: false,
  });
  signOutMock.mockClear();
  unregisterMock.mockClear();
  getDevicePushTokenMock.mockClear();
});

describe("auth store", () => {
  it("starts uninitialized with no session", () => {
    const { session, isInitialized } = useAuthStore.getState();
    expect(session).toBeNull();
    expect(isInitialized).toBe(false);
  });

  it("setSession stores the session", () => {
    const s = sessionWithRole("customer");
    useAuthStore.getState().setSession(s);
    expect(useAuthStore.getState().session).toBe(s);
    expect(useAuthStore.getState().isCoach).toBe(false);
  });

  it("derives isCoach from the JWT role claim (coach + admin)", () => {
    useAuthStore.getState().setSession(sessionWithRole("coach"));
    expect(useAuthStore.getState().isCoach).toBe(true);

    useAuthStore.getState().setSession(sessionWithRole("admin"));
    expect(useAuthStore.getState().isCoach).toBe(true);

    useAuthStore.getState().setSession(sessionWithRole());
    expect(useAuthStore.getState().isCoach).toBe(false);
  });

  it("signOut calls supabase and clears session, boot, and coach flag", async () => {
    useAuthStore.getState().setSession(sessionWithRole("coach"));
    await useAuthStore.getState().signOut();
    expect(signOutMock).toHaveBeenCalledTimes(1);
    // scope "local" — this device only. supabase-js defaults to "global",
    // which would also revoke the user's web/other-device refresh tokens
    // (the reverse of the 2026-07-01 web-idle-logout-kills-mobile incident).
    expect(signOutMock).toHaveBeenCalledWith({ scope: "local" });
    const state = useAuthStore.getState();
    expect(state.session).toBeNull();
    expect(state.boot).toBeNull();
    expect(state.isCoach).toBe(false);
  });

  it("clears local state and RESOLVES when supabase signOut throws", async () => {
    signOutMock.mockRejectedValueOnce(new Error("network down"));
    useAuthStore.getState().setSession(sessionWithRole("customer"));
    // Must not reject: every call site is `void signOut()`, so a rejection is
    // an unhandled promise rejection with the local teardown already done.
    await expect(useAuthStore.getState().signOut()).resolves.toBeUndefined();
    expect(useAuthStore.getState().session).toBeNull();
  });

  it("unregisters this device's push token (with the bearer) BEFORE revoking the session", async () => {
    useAuthStore.getState().setSession(sessionWithRole("customer"));
    await useAuthStore.getState().signOut();

    // Android's device push token IS the FCM token — dropped server-side so the
    // device stops receiving this user's notifications (and the token is freed
    // for the next user on a shared/handed-down phone).
    expect(unregisterMock).toHaveBeenCalledWith("fcm-token-xyz");
    // ...and it must run BEFORE supabase.auth.signOut, which revokes the bearer
    // the unregister DELETE authenticates with.
    expect(unregisterMock.mock.invocationCallOrder[0]!).toBeLessThan(
      signOutMock.mock.invocationCallOrder[0]!,
    );
    expect(signOutMock).toHaveBeenCalledWith({ scope: "local" });
  });

  it("still signs out and clears state when the push-token unregister fails", async () => {
    unregisterMock.mockRejectedValueOnce(new Error("offline"));
    useAuthStore.getState().setSession(sessionWithRole("customer"));
    await useAuthStore.getState().signOut();
    // Push cleanup is fully swallowed — never blocks sign-out.
    expect(signOutMock).toHaveBeenCalledTimes(1);
    expect(useAuthStore.getState().session).toBeNull();
  });
});
