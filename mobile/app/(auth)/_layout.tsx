import { Redirect, Stack, usePathname } from "expo-router";
import { useSession } from "../../hooks/useSession";

export default function AuthLayout() {
  const { session, isInitialized, mfaRequired, mfaEnrollRequired } = useSession();
  const pathname = usePathname();

  if (!isInitialized) return null; // splash screen still up

  if (session) {
    const onEnroll = pathname.endsWith("/mfa-enroll");
    const onChallenge = pathname.endsWith("/mfa");

    // MFA is mandatory and no factor is enrolled yet → hold at the enrollment
    // screen (mirrors web `completePostAuth`'s no-factor→/auth/mfa/enroll).
    if (mfaEnrollRequired && !onEnroll) return <Redirect href="/(auth)/mfa-enroll" />;
    // A TOTP challenge is still owed → hold at the challenge screen (mirrors web
    // middleware's aal1→/auth/mfa). Without this guard the generic "session →
    // /(app)" advance below made the challenge screen unreachable, silently
    // skipping 2FA on mobile.
    if (mfaRequired && !onChallenge) return <Redirect href="/(auth)/mfa" />;
    // Fully satisfied (aal2). Advance to the app — EXCEPT stay on the enroll
    // screen so it can show its post-verify recovery-codes step and navigate
    // itself (the session flips to aal2 the instant the factor verifies; we
    // must not yank the user off before they save their codes).
    if (!mfaRequired && !mfaEnrollRequired && !onEnroll) return <Redirect href="/(app)" />;
  }

  return <Stack screenOptions={{ headerShown: false }} />;
}
