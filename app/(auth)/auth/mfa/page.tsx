import type { Metadata } from "next";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { createClient, getAssuranceLevelQuiet } from "@/lib/auth/server";
import { getRequestUser } from "@/lib/auth/request-user";
import { safeNextPath } from "@/lib/auth/safe-next";
import MfaVerifyForm from "./MfaVerifyForm";
import Heading from "@/components/ui/Heading";

export const metadata: Metadata = {
  title: "Two-Factor Authentication",
  robots: { index: false, follow: false },
};

export default async function MfaPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string; reason?: string }>;
}) {
  const { next: rawNext, reason } = await searchParams;
  const next = safeNextPath(rawNext);

  // The middleware already fast-verified the access-token JWT locally and
  // stamped the user + assurance level onto request headers. Reading those
  // avoids two fresh Supabase round-trips per page load (getUser ~100-300ms,
  // plus the getSession decode behind getAuthenticatorAssuranceLevel). Fall
  // back to the Supabase client only when the headers are missing (e.g. the
  // slow path refreshed an expiring token and didn't stamp the level).
  const user = await getRequestUser();
  if (!user) redirect("/login");

  const isStepUp = reason === "stepup";

  const h = await headers();
  const headerAal = h.get("x-mic-aal");

  let currentLevelIsAal2: boolean;
  if (headerAal) {
    currentLevelIsAal2 = headerAal === "aal2";
  } else {
    const supabase = await createClient();
    const { data: aalData } = await getAssuranceLevelQuiet(supabase);
    currentLevelIsAal2 = aalData?.currentLevel === "aal2";
  }

  // If already at AAL2 AND this isn't a step-up challenge, nothing to do.
  // Step-up always asks for a fresh code even if currentLevel is aal2,
  // because the "recent" window may have expired on the cookie side.
  if (!isStepUp && currentLevelIsAal2) {
    redirect(next);
  }

  const nextPath = next;

  return (
    <div className="w-full max-w-md">
      <div className="bg-white rounded-3xl shadow-sm p-8 lg:p-10">
        <div className="flex items-center justify-center w-12 h-12 bg-brand-green/10 rounded-2xl mx-auto mb-6">
          <svg className="w-6 h-6 text-brand-green" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z" />
          </svg>
        </div>
        <Heading level={2} className="text-center mb-2">
          {isStepUp ? "Confirm it's you" : "Two-factor authentication"}
        </Heading>
        <p className="text-sm text-gray-600 text-center leading-relaxed mb-8">
          {isStepUp
            ? "This action requires you to confirm with your authenticator app. Enter the current 6-digit code to continue."
            : "Open your authenticator app and enter the 6-digit code for Make It Compound."}
        </p>

        <MfaVerifyForm next={nextPath} />
      </div>
    </div>
  );
}
