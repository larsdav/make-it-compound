import type { Metadata } from "next";
import Link from "next/link";
import { getEnvAsync } from "@/lib/cf-context";
import { sha256Hex } from "@/lib/crypto";
import { signupsEnabled } from "@/lib/signups";
import SignupForm from "./SignupForm";
import Alert from "@/components/ui/Alert";
import { PRICE_MONTHLY_USD, PRICE_ANNUAL_USD, TRIAL_DAYS } from "@/app/(main)/_home/pricing-constants";
import Heading from "@/components/ui/Heading";

export const metadata: Metadata = {
  title: "Sign Up",
  description: `Create your Make It Compound account — ${TRIAL_DAYS}-day free trial, no credit card required.`,
};

// Cookies for the invite-token round-trip (mic_invite_token,
// mic_household_invite) are written by middleware.ts when the request
// hits `/signup?invite=...` or `/signup?household_invite=...`. Server
// Components can't write cookies in Next.js 16; this page only reads
// the invite token from searchParams to render the preview.

interface InvitePreview {
  coachName:      string;
  invitedEmail:   string;
  personalMessage: string | null;
  invalid?:       string;
}

async function previewInvite(token: string): Promise<InvitePreview | null> {
  const env = await getEnvAsync();
  // client_invitations lives in compound-sessions; coach_profiles in compound-core.
  // `token` column stores the SHA-256 hash; URL carries the raw value.
  const tokenHash = await sha256Hex(token);
  const invitation = await env.DB_SESSIONS
    .prepare(
      "SELECT coach_id, invited_email, personal_message, status, expires_at " +
      "FROM client_invitations WHERE token = ? LIMIT 1",
    )
    .bind(tokenHash)
    .first<{
      coach_id: string;
      invited_email: string;
      personal_message: string | null;
      status: string;
      expires_at: string;
    }>();
  if (!invitation) return { coachName: "", invitedEmail: "", personalMessage: null, invalid: "Invitation not found." };
  if (invitation.status !== "pending") return { coachName: "", invitedEmail: "", personalMessage: null, invalid: `Invitation is ${invitation.status}.` };
  if (new Date(invitation.expires_at).getTime() < Date.now()) {
    return { coachName: "", invitedEmail: "", personalMessage: null, invalid: "Invitation has expired." };
  }

  const coachProfile = await env.DB_CORE
    .prepare("SELECT display_name FROM coach_profiles WHERE id = ? LIMIT 1")
    .bind(invitation.coach_id)
    .first<{ display_name: string }>();

  return {
    coachName:       coachProfile?.display_name ?? "Your coach",
    invitedEmail:    invitation.invited_email,
    personalMessage: invitation.personal_message,
  };
}

export default async function SignupPage({
  searchParams,
}: {
  searchParams: Promise<{ invite?: string; household_invite?: string }>;
}) {
  // Pre-launch: account creation is closed. Show a "coming soon" state instead
  // of the form so every CTA that links here lands somewhere coherent.
  if (!signupsEnabled()) {
    return (
      <div className="w-full max-w-md">
        <div className="bg-white rounded-3xl shadow-sm p-8 lg:p-10 text-center">
          <p className="text-gold-deep font-semibold text-xs uppercase tracking-widest mb-3">
            Launching soon
          </p>
          <Heading level={2} className="mb-3">
            Sign-ups aren&apos;t open yet
          </Heading>
          <p className="text-sm text-gray-600 leading-relaxed mb-6">
            Make It Compound is putting the finishing touches on launch. New
            accounts will open shortly — thanks for your patience.
          </p>
          <Link
            href="/"
            className="text-brand-green hover:text-brand-gold transition-colors font-medium text-sm"
          >
            ← Back to home
          </Link>
          <p className="text-xs text-gray-400 mt-6 leading-relaxed">
            Already have an account?{" "}
            <Link href="/login" className="text-brand-green hover:text-brand-gold transition-colors font-medium">
              Log in
            </Link>
          </p>
        </div>
      </div>
    );
  }

  const { invite } = await searchParams;
  // The household_invite path doesn't need a preview block — middleware
  // already wrote the cookie; the rest of the redemption happens in
  // /auth/callback after the user signs up.
  let invitePreview: InvitePreview | null = null;

  if (invite && /^[a-f0-9]{64}$/i.test(invite)) {
    // Cookie was set by middleware before we got here; this page just
    // renders the preview so the user sees who invited them.
    invitePreview = await previewInvite(invite);
  }

  return (
    <div className="w-full max-w-md">
      <div className="bg-white rounded-3xl shadow-sm p-8 lg:p-10">
        <Heading level={2} className="mb-2">
          {invitePreview && !invitePreview.invalid ? "Accept your invitation" : "Start your free trial"}
        </Heading>
        <p className="text-sm text-gray-600 leading-relaxed mb-6">
          {invitePreview && !invitePreview.invalid
            ? <>{invitePreview.coachName} invited you to Compound. Set up your free account to connect.</>
            : <>Track your money in one place. {TRIAL_DAYS} days free, then ${PRICE_MONTHLY_USD}/month or ${PRICE_ANNUAL_USD}/year.</>
          }
        </p>

        {invitePreview?.invalid && (
          <Alert variant="danger" className="mb-4">
            {invitePreview.invalid} You can still sign up — you&apos;ll just need to ask your coach for a new invitation.
          </Alert>
        )}

        {invitePreview && !invitePreview.invalid && invitePreview.personalMessage && (
          <blockquote className="mb-4 px-4 py-3 border-l-4 border-brand-gold bg-brand-cream rounded-r-xl text-sm text-gray-700 italic">
            “{invitePreview.personalMessage}”
          </blockquote>
        )}

        <SignupForm />

        <p className="text-xs text-gray-400 mt-8 text-center leading-relaxed">
          Already have an account?{" "}
          <Link href="/login" className="text-brand-green hover:text-brand-gold transition-colors font-medium">
            Log in
          </Link>
        </p>

        <p className="text-xs text-gray-400 mt-4 text-center leading-relaxed">
          By creating an account you agree to our{" "}
          <a href="/terms" target="_blank" rel="noopener noreferrer" className="text-brand-green hover:text-brand-gold transition-colors">Terms</a>{" "}
          and{" "}
          <a href="/privacy" target="_blank" rel="noopener noreferrer" className="text-brand-green hover:text-brand-gold transition-colors">Privacy Policy</a>.
        </p>
      </div>
    </div>
  );
}
