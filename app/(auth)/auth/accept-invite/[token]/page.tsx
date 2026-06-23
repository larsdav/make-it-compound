import type { Metadata } from "next";
import Link from "next/link";
import { getEnvAsync } from "@/lib/cf-context";
import { sha256Hex } from "@/lib/crypto";
import AcceptInviteForm from "./AcceptInviteForm";
import Heading from "@/components/ui/Heading";

export const metadata: Metadata = {
  title: "Accept Invite",
  robots: { index: false, follow: false },
};

export default async function AcceptInvitePage({
  params,
}: {
  params: Promise<{ token: string }>;
}) {
  const { token } = await params;
  const env = await getEnvAsync();

  // `invites.token` stores the SHA-256 hash; the URL carries the raw value.
  const tokenHash = await sha256Hex(token);
  const invite = await env.DB_CORE
    .prepare(
      "SELECT id, email, expires_at, redeemed_at FROM invites WHERE token = ? LIMIT 1",
    )
    .bind(tokenHash)
    .first<{ id: string; email: string; expires_at: string; redeemed_at: string | null }>();

  const now = new Date();
  const expired = invite ? new Date(invite.expires_at) < now : false;
  const redeemed = !!invite?.redeemed_at;
  const valid = invite && !expired && !redeemed;

  return (
    <div className="w-full max-w-md">
      <div className="bg-white rounded-3xl shadow-sm p-8 lg:p-10">
        {!invite && <InvalidState reason="not_found" />}
        {invite && expired && <InvalidState reason="expired" />}
        {invite && redeemed && <InvalidState reason="redeemed" />}
        {valid && <AcceptInviteForm invite={invite} token={token} />}
      </div>
    </div>
  );
}

function InvalidState({ reason }: { reason: "not_found" | "expired" | "redeemed" }) {
  const messages = {
    not_found: {
      title: "Invite Not Found",
      body: "This invitation link doesn't match anything we have on file. Double-check the URL or reach out for a new invite.",
    },
    expired: {
      title: "Invite Expired",
      body: "This invitation has expired. Reach out and we'll send you a fresh one.",
    },
    redeemed: {
      title: "Already Redeemed",
      body: "This invitation has already been used. Sign in below to access your account.",
    },
  } as const;
  const { title, body } = messages[reason];

  return (
    <div className="text-center">
      <Heading level={2} className="mb-3">{title}</Heading>
      <p className="text-sm text-gray-600 leading-relaxed mb-8">{body}</p>
      <div className="flex flex-col gap-3">
        <Link
          href="/login"
          className="inline-block bg-brand-green dark:bg-pine-deep text-white font-bold py-3 px-6 rounded-xl hover:bg-emerald-800 dark:hover:bg-evergreen transition-colors text-sm"
        >
          Go to sign in
        </Link>
        <a
          href="mailto:hello@makeitcompound.com"
          className="text-brand-green text-sm hover:text-brand-gold transition-colors"
        >
          hello@makeitcompound.com
        </a>
      </div>
    </div>
  );
}
