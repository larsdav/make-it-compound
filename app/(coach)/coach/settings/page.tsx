import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/auth/server";
import { getEnvAsync } from "@/lib/cf-context";
import { getCoachSubscriptionState, COACH_PLAN_DISPLAY } from "@/lib/coach/billing";
import { getSeatUsage } from "@/lib/coach/sponsorship";
import CoachProfileForm from "./CoachProfileForm";
import AcceptingClientsToggle from "./AcceptingClientsToggle";
import CoachAvatarUpload from "@/components/coach/CoachAvatarUpload";
import PublicSlugCard from "@/components/coach/PublicSlugCard";
import BrandingCard from "@/components/coach/BrandingCard";
import CoachReferralCard from "@/components/coach/CoachReferralCard";
import { getCoachReferralStats } from "@/lib/coach/referrals";
import BillingActions from "./billing/BillingActions";
import CancelCoachPlanFlow from "./billing/CancelCoachPlanFlow";
import { getSlugForCoach } from "@/lib/coach/slug";
import { getBrandingForCoach } from "@/lib/coach/branding";
import PageShell from "@/components/app/PageShell";
import PageHeader from "@/components/app/PageHeader";
import Alert from "@/components/ui/Alert";
import Card from "@/components/ui/Card";

export const metadata: Metadata = {
  title: "Coach · Settings",
  robots: { index: false, follow: false },
};

export const dynamic = "force-dynamic";

type Tab = "profile" | "branding" | "billing" | "refer";

function parseTab(raw: string | undefined): Tab {
  if (raw === "branding" || raw === "billing" || raw === "refer") return raw;
  return "profile";
}

export default async function CoachSettingsPage({
  searchParams,
}: {
  searchParams: Promise<{ tab?: string; upgrade?: string }>;
}) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const { tab: rawTab, upgrade } = await searchParams;
  const tab = parseTab(rawTab);
  // Upsell context forwarded by a gated feature (e.g. the payments plan-tier
  // gate redirects here with ?upgrade=payments).
  const upgradePrompt = upgrade === "payments";

  const env = await getEnvAsync();
  const siteUrl = process.env.NEXT_PUBLIC_SITE_URL ?? "https://makeitcompound.com";

  const [rawProfile, sub, publicSlug, branding, cancelState, clientCountRow, seatUsage, referralStats] = await Promise.all([
    env.DB_CORE
      .prepare(
        // connection_code lives on profiles, not coach_profiles — migration 0070
        // permanently nulled coach_profiles.connection_code (the canonical column
        // is profiles.coach_connection_code).
        `SELECT cp.display_name, cp.short_bio, cp.bio, cp.website, cp.booking_url,
                cp.specialties, cp.is_accepting_clients, cp.client_limit, cp.avatar_r2_key,
                p.coach_connection_code AS connection_code
         FROM coach_profiles cp
         JOIN profiles p ON p.id = cp.id
         WHERE cp.id = ? LIMIT 1`,
      )
      .bind(user.id)
      .first<{
        display_name: string;
        short_bio: string | null;
        bio: string | null;
        website: string | null;
        booking_url: string | null;
        specialties: string;
        is_accepting_clients: number;
        connection_code: string | null;
        client_limit: number;
        avatar_r2_key: string | null;
      }>(),
    getCoachSubscriptionState(user.id),
    getSlugForCoach(user.id).catch(() => null),
    getBrandingForCoach(user.id).catch(() => null),
    env.DB_CORE
      .prepare(
        `SELECT cancel_at_period_end, cancel_at, billing_subscription_ref
         FROM coach_subscriptions WHERE coach_id = ? LIMIT 1`,
      )
      .bind(user.id)
      .first<{ cancel_at_period_end: number; cancel_at: string | null; billing_subscription_ref: string | null }>()
      .catch(() => null),
    env.DB_CORE
      .prepare("SELECT COUNT(*) AS n FROM coach_connections WHERE coach_id = ? AND status = 'active'")
      .bind(user.id)
      .first<{ n: number }>()
      .catch(() => null),
    getSeatUsage(user.id).catch(() => null),
    // Only the refer tab needs stats, and getCoachReferralStats get-or-creates
    // the share code — don't mint codes on every settings visit.
    tab === "refer" ? getCoachReferralStats(env, user.id).catch(() => null) : Promise.resolve(null),
  ]);

  const isPendingCancel = (cancelState?.cancel_at_period_end ?? 0) === 1;
  const cancelEndsAt = cancelState?.cancel_at ?? sub.currentPeriodEndsAt;
  const cancelEndsAtFormatted = cancelEndsAt
    ? new Date(cancelEndsAt).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" })
    : null;
  const activeClients = clientCountRow?.n ?? 0;

  const profile = rawProfile && {
    display_name: rawProfile.display_name,
    short_bio: rawProfile.short_bio,
    bio: rawProfile.bio,
    website: rawProfile.website,
    booking_url: rawProfile.booking_url,
    avatar_r2_key: rawProfile.avatar_r2_key,
    specialties: ((): string[] => {
      try { return JSON.parse(rawProfile.specialties) as string[]; } catch { return []; }
    })(),
    is_accepting_clients: rawProfile.is_accepting_clients === 1,
    connection_code: rawProfile.connection_code,
    client_limit: rawProfile.client_limit,
  };

  const TABS: Array<{ id: Tab; label: string }> = [
    { id: "profile",  label: "Profile" },
    { id: "branding", label: "Branding" },
    { id: "billing",  label: "Billing" },
    { id: "refer",    label: "Refer a Coach" },
  ];

  return (
    <PageShell width="standard">
      <PageHeader eyebrow="Coach" title="Settings" />

      {/* Tab nav */}
      <nav className="flex gap-1 mb-8 border-b border-stone-200 dark:border-white/8" aria-label="Settings sections">
        {TABS.map(({ id, label }) => (
          <Link
            key={id}
            href={id === "profile" ? "/coach/settings" : `/coach/settings?tab=${id}`}
            className={`px-4 py-2.5 text-sm font-semibold rounded-t-lg -mb-px border-b-2 transition-colors ${
              tab === id
                ? "border-brand-green text-brand-green dark:border-emerald-400 dark:text-emerald-400 bg-white dark:bg-ink-800"
                : "border-transparent text-gray-500 dark:text-ink-50/65 hover:text-brand-black dark:hover:text-ink-50"
            }`}
            aria-current={tab === id ? "page" : undefined}
          >
            {label}
          </Link>
        ))}
        {/* Dedicated route, not a ?tab= — deep-linkable from client panels. */}
        <Link
          href="/coach/settings/methodology"
          className="px-4 py-2.5 text-sm font-semibold rounded-t-lg -mb-px border-b-2 border-transparent text-gray-500 dark:text-ink-50/65 hover:text-brand-black dark:hover:text-ink-50 transition-colors"
        >
          Methodology
        </Link>
      </nav>

      {/* Profile tab */}
      {tab === "profile" && (
        <div className="space-y-6">
          <Card bordered className="p-6">
            <h2 className="text-sm font-bold text-brand-black dark:text-ink-50 mb-1">Directory Photo</h2>
            <p className="text-xs text-gray-500 dark:text-ink-50/65 mb-4 leading-relaxed">
              Shown on your card in <code>/app/find-a-coach</code>. Headshot, well-lit, square-cropped.
            </p>
            <CoachAvatarUpload
              currentKey={profile?.avatar_r2_key ?? null}
              displayName={profile?.display_name ?? ""}
            />
          </Card>

          <Card bordered className="p-6">
            <h2 className="text-sm font-bold text-brand-black dark:text-ink-50 mb-4">Profile</h2>
            <p className="text-xs text-gray-500 dark:text-ink-50/65 mb-4 leading-relaxed">
              These fields power your card in the in-app coach directory at <code>/app/find-a-coach</code>.
              A short bio + booking URL are what turn a directory listing into a booked intro call.
            </p>
            <CoachProfileForm
              defaults={{
                displayName: profile?.display_name ?? "",
                website:     profile?.website ?? "",
                bookingUrl:  profile?.booking_url ?? "",
                specialties: (profile?.specialties ?? []).join(", "),
                shortBio:    profile?.short_bio ?? "",
                bio:         profile?.bio ?? "",
              }}
            />
          </Card>

          <Card bordered className="p-6">
            <h2 className="text-sm font-bold text-brand-black dark:text-ink-50 mb-2">Your Coach Code</h2>
            <p className="text-xs text-gray-500 dark:text-ink-50/65 mb-3">Clients enter this code in their settings to connect with you.</p>
            <code className="block px-3 py-2 bg-stone-100 dark:bg-ink-750 rounded font-mono text-brand-green dark:text-emerald-400 text-base">
              {profile?.connection_code ?? "—"}
            </code>
          </Card>

          <Card bordered className="p-6">
            <h2 className="text-sm font-bold text-brand-black dark:text-ink-50 mb-2">Accepting New Clients?</h2>
            <p className="text-xs text-gray-500 dark:text-ink-50/65 mb-3">When off, your coach code stops accepting new connections.</p>
            <AcceptingClientsToggle accepting={profile?.is_accepting_clients ?? false} />
          </Card>
        </div>
      )}

      {/* Branding tab */}
      {tab === "branding" && (
        <div className="space-y-6">
          <PublicSlugCard initialSlug={publicSlug} siteUrl={siteUrl} />
          <BrandingCard
            isPro={sub.hasActive && sub.plan === "pro"}
            initialTagline={branding?.brandTagline ?? null}
            initialLogoKey={branding?.logoR2Key ?? null}
          />
        </div>
      )}

      {/* Billing tab */}
      {tab === "billing" && (
        <div className="space-y-6">
          {upgradePrompt && sub.plan !== "pro" && (
            <Alert variant="info">
              <strong className="font-semibold">Client invoicing is a Pro feature.</strong>{" "}
              Upgrade to Pro to bill your clients and track payments through Compound —
              issue invoices, send reminders, and set up recurring retainers, all
              alongside each client&apos;s financial picture. Choose the Pro plan below to
              unlock it.
            </Alert>
          )}
          <Card bordered className="p-6">
            {sub.hasActive && sub.plan ? (
              <div>
                <p className="text-xs uppercase tracking-wider text-gray-500 dark:text-ink-50/65 font-semibold mb-1">Current Plan</p>
                <p className="text-2xl font-bold text-brand-black dark:text-ink-50">{COACH_PLAN_DISPLAY[sub.plan].name}</p>
                <p className="text-sm text-gray-600">${COACH_PLAN_DISPLAY[sub.plan].priceUsd}/mo · {COACH_PLAN_DISPLAY[sub.plan].clients}</p>
                <p className="text-sm text-gray-500 dark:text-ink-50/65 mt-2">
                  Status: <span className="font-mono capitalize">{sub.status}</span>
                  {sub.currentPeriodEndsAt && (
                    <> · renews {new Date(sub.currentPeriodEndsAt).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" })}</>
                  )}
                </p>
              </div>
            ) : (
              <p className="text-sm text-gray-600">No active subscription. Choose a plan to unlock the coach dashboard.</p>
            )}
          </Card>

          {isPendingCancel && (
            <Alert variant="warning">
              Your coaching plan is set to cancel
              {cancelEndsAtFormatted ? ` on ${cancelEndsAtFormatted}` : " at the end of the billing period"} and
              won&apos;t renew. You keep full access until then, and your clients will be
              notified when it ends. Changed your mind? Resume from the billing portal below.
            </Alert>
          )}

          {sub.hasActive && seatUsage && (
            <Card bordered className="p-6">
              <p className="text-xs uppercase tracking-wider text-gray-500 dark:text-ink-50/65 font-semibold mb-1">Sponsored Client Seats</p>
              <p className="text-2xl font-bold text-brand-black dark:text-ink-50">
                {seatUsage.activeSeats} <span className="text-base font-medium text-gray-500 dark:text-ink-50/65">of {seatUsage.includedSeats} included</span>
              </p>
              <p className="text-sm text-gray-600 dark:text-ink-50/80 mt-1">
                Each seat covers a client&apos;s Compound subscription — they never see a bill.
                {seatUsage.overageSeats > 0
                  ? ` You're using ${seatUsage.overageSeats} extra seat${seatUsage.overageSeats === 1 ? "" : "s"} at $${seatUsage.overageUnitUsd}/mo each.`
                  : ` Beyond ${seatUsage.includedSeats}, extra seats are $${seatUsage.overageUnitUsd}/mo each.`}
              </p>
              <p className="text-xs text-gray-500 dark:text-ink-50/65 mt-2">
                Sponsor or stop sponsoring from each client&apos;s page. Extra seats are added
                to this subscription automatically — no separate checkout — charged prorated
                that day and renewed in your monthly total.
              </p>
            </Card>
          )}

          <BillingActions hasActiveSub={sub.hasActive} currentPlan={sub.plan} />

          {sub.hasActive && !isPendingCancel && cancelState?.billing_subscription_ref && (
            <div className="pt-2 border-t border-stone-100 dark:border-white/8">
              <CancelCoachPlanFlow
                activeClients={activeClients}
                endsAtFormatted={cancelEndsAtFormatted}
              />
            </div>
          )}

          <p className="text-xs text-gray-500 dark:text-ink-50/65">
            Clients you don&apos;t sponsor pay for their own consumer subscriptions
            through their own accounts.
          </p>
        </div>
      )}

      {/* Refer a Coach tab (coach-refers-coach loop, 2026-07-09) */}
      {tab === "refer" && (
        referralStats ? (
          <CoachReferralCard
            url={`${siteUrl}/r/coach/${referralStats.code}`}
            stats={referralStats}
          />
        ) : (
          <Card bordered className="p-6">
            <p className="text-sm text-gray-600 dark:text-ink-50/80">
              We couldn&apos;t load your referral link right now. Refresh to try again.
            </p>
          </Card>
        )
      )}
    </PageShell>
  );
}
