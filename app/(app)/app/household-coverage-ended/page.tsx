import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/auth/server";
import { getEnvAsync } from "@/lib/cf-context";
import { getUserHousehold, getHouseholdMembers } from "@/lib/household";
import Heading from "@/components/ui/Heading";

export const metadata: Metadata = {
  title: "Household Subscription Ended",
  robots: { index: false, follow: false },
};

/**
 * Where a household MEMBER lands when their app access lapses.
 *
 * Members ride on the household owner's subscription (gateForApp household
 * bundling). When the owner cancels or their payment fails — and the member
 * has no valid subscription of their own — gateForApp redirects here instead
 * of /pricing so the messaging reflects that it was the household plan that
 * ended. The member can still start their own individual subscription.
 *
 * This route is in ALWAYS_ALLOWED_PREFIXES so a gated member can render it.
 */
export default async function HouseholdCoverageEndedPage() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const env = await getEnvAsync();

  // Best-effort: surface the owner's name so the member knows who to contact.
  let ownerName: string | null = null;
  try {
    const household = await getUserHousehold(user.id, env);
    if (household) {
      const members = await getHouseholdMembers(household.id, env);
      ownerName = members.find((m) => m.role === "owner")?.fullName ?? null;
    }
  } catch {
    // Non-fatal — the page still renders without the owner's name.
  }

  return (
    <div className="mx-auto max-w-xl px-4 py-16">
      <div className="rounded-2xl border border-amber-200 bg-amber-50 dark:border-amber-900/40 dark:bg-amber-950/20 p-8 text-center">
        <Heading level={2}>
          Your household&rsquo;s Compound plan has ended
        </Heading>
        <p className="mt-4 text-gray-700 dark:text-ink-50/80">
          {ownerName
            ? `The subscription managed by ${ownerName} is no longer active, so shared access to Compound has paused.`
            : "The subscription that covered your household is no longer active, so shared access to Compound has paused."}
        </p>
        <p className="mt-2 text-gray-700 dark:text-ink-50/80">
          Ask your household owner to update billing to restore everyone&rsquo;s
          access &mdash; or start your own subscription below to keep going on
          your own.
        </p>

        <div className="mt-8 flex flex-col items-center gap-3">
          <Link
            href="/pricing"
            className="inline-flex min-h-[44px] items-center justify-center rounded-lg bg-emerald-600 dark:bg-pine-deep px-6 font-semibold text-white transition hover:bg-emerald-700 dark:hover:bg-evergreen"
          >
            Subscribe individually
          </Link>
          <Link
            href="/app/settings/household"
            className="text-sm font-medium text-gray-600 dark:text-ink-50/65 underline-offset-2 hover:underline"
          >
            View household settings
          </Link>
        </div>
      </div>
    </div>
  );
}
