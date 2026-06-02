/**
 * Auth state provider. The Supabase SDK manages the session lifecycle;
 * this context just exposes a stable React surface for screens to read
 * `{ session, status, signOut }` without each one wiring up its own
 * `onAuthStateChange`.
 *
 * `status` is the discriminator the root layout uses to decide whether
 * to render the auth stack or the app stack.
 */

import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import type { Session } from "@supabase/supabase-js";
import { supabase } from "./supabase";

type AuthStatus = "loading" | "signed-out" | "signed-in";

interface AuthState {
  session:  Session | null;
  status:   AuthStatus;
  signOut:  () => Promise<void>;
}

const AuthContext = createContext<AuthState>({
  session: null,
  status:  "loading",
  signOut: async () => {},
});

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [status,  setStatus]  = useState<AuthStatus>("loading");

  useEffect(() => {
    let alive = true;
    supabase.auth.getSession().then(({ data }) => {
      if (!alive) return;
      setSession(data.session);
      setStatus(data.session ? "signed-in" : "signed-out");
    });
    const { data: sub } = supabase.auth.onAuthStateChange((_event, next) => {
      setSession(next);
      setStatus(next ? "signed-in" : "signed-out");
    });
    return () => {
      alive = false;
      sub.subscription.unsubscribe();
    };
  }, []);

  const value: AuthState = {
    session,
    status,
    async signOut() {
      await supabase.auth.signOut();
    },
  };

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  return useContext(AuthContext);
}
