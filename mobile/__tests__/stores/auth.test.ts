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

  it("clears local state even when supabase signOut throws", async () => {
    signOutMock.mockRejectedValueOnce(new Error("network down"));
    useAuthStore.getState().setSession(sessionWithRole("customer"));
    await expect(useAuthStore.getState().signOut()).rejects.toThrow("network down");
    expect(useAuthStore.getState().session).toBeNull();
  });
});
