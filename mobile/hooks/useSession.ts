import type { Session } from "@supabase/supabase-js";
import { useAuthStore } from "../stores/auth";

/** The restored Supabase session plus init state — the auth-gate primitive. */
export function useSession(): {
  session: Session | null;
  isInitialized: boolean;
  isCoach: boolean;
  mfaRequired: boolean;
  mfaEnrollRequired: boolean;
} {
  const session = useAuthStore((s) => s.session);
  const isInitialized = useAuthStore((s) => s.isInitialized);
  const isCoach = useAuthStore((s) => s.isCoach);
  const mfaRequired = useAuthStore((s) => s.mfaRequired);
  const mfaEnrollRequired = useAuthStore((s) => s.mfaEnrollRequired);
  return { session, isInitialized, isCoach, mfaRequired, mfaEnrollRequired };
}
