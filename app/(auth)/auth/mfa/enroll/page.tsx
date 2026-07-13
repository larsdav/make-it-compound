import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { createClient, getAssuranceLevelQuiet } from "@/lib/auth/server";
import { safeNextPath } from "@/lib/auth/safe-next";
import MfaEnrollForm from "./MfaEnrollForm";
import Heading from "@/components/ui/Heading";

export const metadata: Metadata = {
  title: "Set Up Two-Factor Authentication",
  robots: { index: false, follow: false },
};

export default async function MfaEnrollPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string }>;
}) {
  const { next: rawNext } = await searchParams;
  const next = safeNextPath(rawNext);
  const supabase = await createClient();

  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  // Decide based on whether a VERIFIED factor actually exists — NOT on the
  // session's `currentLevel`. After a user removes their authenticator the
  // access-token `aal` claim stays "aal2" for the life of the session (the
  // assurance level never downgrades until re-login). Gating on currentLevel
  // alone bounced re-enrollment straight back to settings — the user could
  // never set up a new authenticator without logging out first.
  //
  // `nextLevel === "aal2"` is the reliable "a verified factor exists" signal:
  // GoTrue derives it from the user's enrolled+verified factors, so it flips
  // back to "aal1" the moment the factor is unenrolled.
  const { data: aalData } = await getAssuranceLevelQuiet(supabase);
  const hasVerifiedFactor = aalData?.nextLevel === "aal2";

  if (hasVerifiedFactor) {
    // Already fully set up. If the session is elevated there's nothing to do;
    // otherwise it's an AAL1 session that needs to verify, not re-enroll.
    if (aalData?.currentLevel === "aal2") {
      redirect(next);
    }
    redirect(`/auth/mfa?next=${encodeURIComponent(next)}`);
  }

  // No verified factor → proceed to enrollment, even if the session still
  // reports a stale `currentLevel` of "aal2" left over from a removed factor.

  const nextPath = next;

  return (
    <div className="w-full max-w-md">
      <div className="bg-white rounded-3xl shadow-sm p-8 lg:p-10">
        <div className="flex items-center justify-center w-12 h-12 bg-brand-gold/10 rounded-2xl mx-auto mb-6">
          <svg className="w-6 h-6 text-brand-gold" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12l2 2 4-4m5.618-4.016A11.955 11.955 0 0112 2.944a11.955 11.955 0 01-8.618 3.04A12.02 12.02 0 003 9c0 5.591 3.824 10.29 9 11.622 5.176-1.332 9-6.03 9-11.622 0-1.042-.133-2.052-.382-3.016z" />
          </svg>
        </div>
        <Heading level={2} className="text-center mb-2">Secure Your Account</Heading>
        <p className="text-sm text-gray-600 text-center leading-relaxed mb-8">
          Your portal contains sensitive financial data. Set up an authenticator app to add a second layer of protection.
        </p>

        <MfaEnrollForm next={nextPath} />
      </div>
    </div>
  );
}
