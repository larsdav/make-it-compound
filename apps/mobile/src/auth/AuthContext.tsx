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
    let settled = false;
    const settle = (next: Session | null) => {
      if (!alive || settled) return;
      settled = true;
      setSession(next);
      setStatus(next ? "signed-in" : "signed-out");
    };

    // onAuthStateChange fires an INITIAL_SESSION event on subscribe with the
    // restored session — this is the primary, reliable resolver.
    const { data: sub } = supabase.auth.onAuthStateChange((_event, next) => {
      // After initial settle, keep status in sync with later sign-in/out.
      if (!settled) settle(next);
      else if (alive) {
        setSession(next);
        setStatus(next ? "signed-in" : "signed-out");
      }
    });

    // Belt-and-suspenders: getSession() can both REJECT (bad refresh token)
    // AND, in supabase-js on RN/Hermes, HANG indefinitely (internal lock /
    // never-settling refresh). Either would pin status on "loading" forever —
    // a permanent cold-start spinner. Race it against a timeout so the app
    // always resolves to a real screen.
    supabase.auth.getSession()
      .then(({ data }) => settle(data.session))
      .catch(() => settle(null));
    const timer = setTimeout(() => settle(null), 4000);

    return () => {
      alive = false;
      clearTimeout(timer);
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
