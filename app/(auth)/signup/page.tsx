import type { Metadata } from "next";
import Link from "next/link";
import { cookies } from "next/headers";
import { getEnvAsync } from "@/lib/cf-context";
import SignupForm from "./SignupForm";

export const metadata: Metadata = {
  title: "Sign up",
  description: "Create your Make It Compound account — 14-day free trial, no credit card required.",
};

/** Cookie used to carry the coach-invite token across the magic-link round-trip. */
const COACH_INVITE_COOKIE = "mic_invite_token";
/** Cookie used to carry the household-invite token across the magic-link round-trip. */
const HOUSEHOLD_INVITE_COOKIE = "mic_household_invite";

interface InvitePreview {
  coachName:      string;
  invitedEmail:   string;
  personalMessage: string | null;
  invalid?:       string;
}

async function previewInvite(token: string): Promise<InvitePreview | null> {
  const env = await getEnvAsync();
  // client_invitations lives in compound-sessions; coach_profiles in compound-core.
  const invitation = await env.DB_SESSIONS
    .prepare(
      "SELECT coach_id, invited_email, personal_message, status, expires_at " +
      "FROM client_invitations WHERE token = ? LIMIT 1",
    )
    .bind(token)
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
  const { invite, household_invite } = await searchParams;
  let invitePreview: InvitePreview | null = null;

  // Household invitation — UUID token (32 hex chars without dashes)
  if (household_invite && /^[a-f0-9]{32}$/i.test(household_invite)) {
    const c = await cookies();
    c.set(HOUSEHOLD_INVITE_COOKIE, household_invite, {
      httpOnly: true,
      secure:   process.env.NODE_ENV === "production",
      sameSite: "lax",
      path:     "/",
      maxAge:   60 * 60, // 1 hour — covers the magic-link round-trip
    });
  }

  if (invite && /^[a-f0-9]{64}$/i.test(invite)) {
    invitePreview = await previewInvite(invite);

    // Persist the token in a short-lived HttpOnly cookie so /auth/callback
    // can redeem it once the user has authenticated. Token format already
    // validated above so we won't store junk.
    if (invitePreview && !invitePreview.invalid) {
      const c = await cookies();
      c.set(COACH_INVITE_COOKIE, invite, {
        httpOnly: true,
        secure:   process.env.NODE_ENV === "production",
        sameSite: "lax",
        path:     "/",
        maxAge:   60 * 60, // 1 hour — should cover the magic-link round-trip
      });
    }
  }

  return (
    <div className="w-full max-w-md">
      <div className="bg-white rounded-3xl shadow-sm p-8 lg:p-10">
        <h1 className="text-2xl font-bold text-brand-black mb-2">
          {invitePreview && !invitePreview.invalid ? "Accept your invitation" : "Start your free trial"}
        </h1>
        <p className="text-sm text-slate-600 leading-relaxed mb-6">
          {invitePreview && !invitePreview.invalid
            ? <>{invitePreview.coachName} invited you to Compound. Set up your free account to connect.</>
            : <>Track your money in one place. 14 days free, then $12/month or $108/year.</>
          }
        </p>

        {invitePreview?.invalid && (
          <p className="text-sm text-rose-700 bg-rose-50 border border-rose-200 rounded-xl px-4 py-3 mb-4">
            {invitePreview.invalid} You can still sign up — you&apos;ll just need to ask your coach for a new invitation.
          </p>
        )}

        {invitePreview && !invitePreview.invalid && invitePreview.personalMessage && (
          <blockquote className="mb-4 px-4 py-3 border-l-4 border-brand-gold bg-brand-cream rounded-r-xl text-sm text-slate-700 italic">
            “{invitePreview.personalMessage}”
          </blockquote>
        )}

        <SignupForm />

        <p className="text-xs text-slate-400 mt-8 text-center leading-relaxed">
          Already have an account?{" "}
          <Link href="/login" className="text-brand-green hover:text-brand-gold transition-colors font-medium">
            Log in
          </Link>
        </p>

        <p className="text-xs text-slate-400 mt-4 text-center leading-relaxed">
          By creating an account you agree to our{" "}
          <a href="/terms" target="_blank" rel="noopener noreferrer" className="text-brand-green hover:text-brand-gold transition-colors">Terms</a>{" "}
          and{" "}
          <a href="/privacy" target="_blank" rel="noopener noreferrer" className="text-brand-green hover:text-brand-gold transition-colors">Privacy Policy</a>.
        </p>
      </div>
    </div>
  );
}
