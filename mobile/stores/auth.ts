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

export const useAuthStore = create<AuthState>((set) => ({
  session: null,
  boot: null,
  isLoading: false,
  isInitialized: false,
  isCoach: false,

  setSession: (session) => set({ session, isCoach: deriveIsCoach(session) }),
  setBoot: (boot) => set({ boot }),

  initialize: async () => {
    set({ isLoading: true });
    try {
      const { data } = await supabase.auth.getSession();
      set({
        session: data.session,
        isCoach: deriveIsCoach(data.session),
        isLoading: false,
        isInitialized: true,
      });
    } catch (err) {
      Sentry.captureException(err);
      set({ session: null, isCoach: false, isLoading: false, isInitialized: true });
    }
    supabase.auth.onAuthStateChange((_event, session) => {
      set({ session, isCoach: deriveIsCoach(session) });
    });
  },

  signOut: async () => {
    try {
      await supabase.auth.signOut();
    } finally {
      clearStepUpToken();
      // Wipe the encrypted on-disk query cache so this account's financial data
      // never lingers after logout (the per-user buster blocks cross-user
      // restore; this is the privacy wipe on an explicit sign-out).
      clearPersistedCache();
      set({ session: null, boot: null, isCoach: false });
    }
  },
}));
