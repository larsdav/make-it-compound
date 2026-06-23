import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/auth/server";
import { getSponsorshipForClient } from "@/lib/coach/sponsorship";
import Heading from "@/components/ui/Heading";

export const metadata: Metadata = {
  title: "Coach-Sponsored Access Ended",
  robots: { index: false, follow: false },
};

/**
 * Where a previously coach-sponsored client lands when their seat ends.
 *
 * Sponsored clients ride on their coach's seat (gateForApp sponsorship
 * coverage, sponsored_seats migration 0100). When the coach revokes the seat
 * or the coach's own subscription lapses — and the 14-day grace window has
 * passed — gateForApp redirects here instead of /pricing so the messaging
 * reflects that it was the coach's sponsorship that ended. The client can
 * start their own subscription and keeps all their data either way.
 *
 * This route is in ALWAYS_ALLOWED_PREFIXES so a gated client can render it.
 */
export default async function SponsorshipEndedPage() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  // Best-effort: name the coach so the client knows who covered them.
  let coachName: string | null = null;
  try {
    const sponsorship = await getSponsorshipForClient(user.id);
    coachName = sponsorship?.coachName ?? null;
  } catch {
    // Non-fatal — the page still renders without the coach's name.
  }

  return (
    <div className="mx-auto max-w-xl px-4 py-16">
      <div className="rounded-2xl border border-amber-200 bg-amber-50 dark:border-amber-900/40 dark:bg-amber-950/20 p-8 text-center">
        <Heading level={2}>
          Your coach-sponsored access has ended
        </Heading>
        <p className="mt-4 text-gray-700 dark:text-ink-50/80">
          {coachName
            ? `${coachName} was covering your Compound subscription, and that sponsorship is no longer active.`
            : "Your coach was covering your Compound subscription, and that sponsorship is no longer active."}
        </p>
        <p className="mt-2 text-gray-700 dark:text-ink-50/80">
          Everything you built — your budget, accounts, and history — is saved.
          Start your own subscription below to pick up exactly where you left
          off, or talk to your coach about restoring the seat.
        </p>

        <div className="mt-8 flex flex-col items-center gap-3">
          <Link
            href="/app/settings/billing"
            className="inline-flex min-h-[44px] items-center justify-center rounded-lg bg-emerald-600 dark:bg-pine-deep px-6 font-semibold text-white transition hover:bg-emerald-700 dark:hover:bg-evergreen"
          >
            Subscribe individually
          </Link>
          <Link
            href="/app/coach-thread"
            className="text-sm font-medium text-gray-600 dark:text-ink-50/65 underline-offset-2 hover:underline"
          >
            Message your coach
          </Link>
        </div>
      </div>
    </div>
  );
}
