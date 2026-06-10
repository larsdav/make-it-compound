import type { Session } from "@supabase/supabase-js";
import { useAuthStore } from "../stores/auth";

/** The restored Supabase session plus init state — the auth-gate primitive. */
export function useSession(): {
  session: Session | null;
  isInitialized: boolean;
  isCoach: boolean;
} {
  const session = useAuthStore((s) => s.session);
  const isInitialized = useAuthStore((s) => s.isInitialized);
  const isCoach = useAuthStore((s) => s.isCoach);
  return { session, isInitialized, isCoach };
}
