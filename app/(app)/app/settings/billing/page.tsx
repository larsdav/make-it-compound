import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/auth/server";
import { getEnvAsync } from "@/lib/cf-context";
import { getAppBundlingState } from "@/lib/coach/bundling";
import SettingsSubpageHeader from "@/components/app/SettingsSubpageHeader";
import BillingPortalButton from "./BillingPortalButton";
import CheckoutButtons from "./CheckoutButtons";
import ChangePlanButton from "./ChangePlanButton";
import ChangeTierButton from "./ChangeTierButton";
import { ResumeSubscriptionButton } from "./CancelSubscriptionFlow";
import { AnnualUpsellBanner } from "@/components/app/AnnualUpsellBanner";
import { getUserHousehold, getHouseholdMembers } from "@/lib/household";
import { getSponsorshipForClient } from "@/lib/coach/sponsorship";
import { dbListClientInvoices } from "@/lib/mutations/coach-payments";
import ClientInvoicesCard from "./ClientInvoicesCard";
import Alert from "@/components/ui/Alert";
import Card from "@/components/ui/Card";

export const metadata: Metadata = {
  title: "Billing",
  robots: { index: false, follow: false },
};

const STATUS_LABELS: Record<string, { label: string; tone: "ok" | "warn" | "bad" }> = {
  trialing:    { label: "Trial",          tone: "ok"   },
  active:      { label: "Active",         tone: "ok"   },
  past_due:    { label: "Payment Failed", tone: "bad"  },
  cancelled:   { label: "Cancelled",      tone: "bad"  },
  paused:      { label: "Paused",         tone: "warn" },
};

const TONE_CLS: Record<string, string> = {
  ok:   "bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-900/40",
  warn: "bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-900/40",
  bad:  "bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-950/40 dark:text-rose-300 dark:border-rose-900/40",
};

export default async function BillingPage({
  searchParams,
}: {
  searchParams: Promise<{ checkout?: string }>;
}) {
  const { checkout } = await searchParams;
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const env = await getEnvAsync();
  const [sub, annualDismissed, bundling, householdProfile, sponsorship, invoices] = await Promise.all([
    env.DB_CORE
      .prepare(
        `SELECT plan, plan_tier, status, trial_ends_at, current_period_ends_at, billing_customer_ref,
                billing_subscription_ref, billing_provider, cancel_at_period_end, cancel_at
         FROM subscriptions WHERE user_id = ? LIMIT 1`,
      )
      .bind(user.id)
      .first<{
        billing_provider: string;
        plan: string;
        plan_tier: string | null;
        status: string;
        trial_ends_at: string | null;
        current_period_ends_at: string | null;
        billing_customer_ref: string | null;
        billing_subscription_ref: string | null;
        cancel_at_period_end: number | null;
        cancel_at: string | null;
      }>(),
    env.KV_CACHE.get(`annual_upsell_dismissed:${user.id}`).catch(() => null),
    getAppBundlingState(user.id),
    env.DB_CORE
      .prepare("SELECT household_id, household_role, preferred_timezone FROM profiles WHERE id = ? LIMIT 1")
      .bind(user.id)
      .first<{ household_id: string | null; household_role: string | null; preferred_timezone: string | null }>()
      .catch(() => null),
    getSponsorshipForClient(user.id).catch(() => null),
    dbListClientInvoices(user.id).catch(() => []),
  ]);

  // Pin billing dates to the user's timezone so they match the trial-ending /
  // renewal emails (server-rendered on Workers = UTC without this).
  const tz = householdProfile?.preferred_timezone ?? "UTC";

  const isHouseholdMember =
    householdProfile?.household_id != null &&
    householdProfile.household_role === "member";

  // Bundled state: /app access comes from this user's coach subscription, so
  // there's nothing to manage here. Direct them to /coach/settings/billing
  // (the single billing surface) and offer the individual plan only as a
  // graceful downgrade path if they ever cancel the coach plan.
  if (bundling.bundled) {
    return (
      <div className="max-w-2xl mx-auto px-4 sm:px-6 lg:px-0 py-8 space-y-6">
        <SettingsSubpageHeader title="Billing & Subscription" />

        <Card bordered className="p-6">
          <h2 className="text-sm font-bold text-brand-black dark:text-ink-50 mb-2">
            Included with Your Make It Compound Coaching Plan
          </h2>
          <p className="text-sm text-gray-600 dark:text-ink-50/80 leading-relaxed mb-5">
            Your Compound app access is bundled with your
            {bundling.planLabel ? ` ${bundling.planLabel} ` : " "}
            coaching subscription — there&apos;s nothing separate to pay for here.
            Manage your payment method, invoices, and plan in one place.
          </p>
          <Link
            href="/coach/settings/billing"
            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-brand-green dark:bg-pine-deep text-white text-sm font-medium hover:bg-brand-green/90 transition-colors"
          >
            Go to Coach Billing →
          </Link>
        </Card>

        <div className="bg-stone-50 dark:bg-ink-750/40 border border-stone-200 dark:border-white/5 rounded-2xl p-6">
          <h3 className="text-sm font-semibold text-brand-black dark:text-ink-50 mb-1">
            Just Need Compound on Its Own?
          </h3>
          <p className="text-sm text-gray-600 dark:text-ink-50/80 leading-relaxed">
            If you ever cancel your coaching plan, you can keep using Compound on the
            individual plan.{" "}
            <Link href="/pricing" className="text-brand-green font-medium hover:underline">
              See pricing
            </Link>
            .
          </p>
        </div>

        <ClientInvoicesCard invoices={invoices} />
      </div>
    );
  }

  // Coach-sponsored client — access is covered by the coach's seat. Show a
  // notice instead of subscription management UI (mirrors the household
  // branch). A sponsored client with their OWN active sub still sees the
  // normal management UI below so they can cancel their personal billing.
  if (sponsorship?.covering && sponsorship.status === "active" && sub?.status !== "active") {
    return (
      <div className="max-w-2xl mx-auto px-4 sm:px-6 lg:px-0 py-8 space-y-6">
        <SettingsSubpageHeader title="Billing & Subscription" />

        <Card bordered className="p-6">
          <div className="flex items-center justify-between mb-2">
            <h2 className="text-sm font-bold text-brand-black dark:text-ink-50">
              Covered by Your Coach
            </h2>
            <span className={`text-xs px-2 py-0.5 rounded-full border ${TONE_CLS.ok}`}>
              Active
            </span>
          </div>
          <p className="text-sm text-gray-600 dark:text-ink-50/80 leading-relaxed">
            Your Compound access is active — it&apos;s sponsored by{" "}
            {sponsorship.coachName ?? "your coach"}, so there&apos;s nothing to
            pay here. If the sponsorship ever ends you&apos;ll keep access for
            14 days and can subscribe individually any time.
          </p>
        </Card>

        <ClientInvoicesCard invoices={invoices} />
      </div>
    );
  }

  // Household member — access is covered by the owner's subscription.
  // Show a notice instead of subscription management UI to avoid confusion.
  if (isHouseholdMember) {
    let ownerName: string | null = null;
    try {
      const household = await getUserHousehold(user.id, env);
      if (household) {
        const members = await getHouseholdMembers(household.id, env);
        ownerName = members.find((m) => m.role === "owner")?.fullName ?? null;
      }
    } catch {
      // Non-fatal — page renders without owner name.
    }

    // The individual sub may still be "active" with cancel_at_period_end
    // set — it was scheduled to cancel when they joined. Show the end date
    // so they know exactly when their individual billing stops.
    const subEndsAt =
      sub?.status === "active" && sub.current_period_ends_at
        ? new Date(sub.current_period_ends_at).toLocaleDateString("en-US", { timeZone: tz })
        : null;

    return (
      <div className="max-w-2xl mx-auto px-4 sm:px-6 lg:px-0 py-8 space-y-6">
        <SettingsSubpageHeader title="Billing & Subscription" />

        <Card bordered className="p-6">
          <div className="flex items-center justify-between mb-2">
            <h2 className="text-sm font-bold text-brand-black dark:text-ink-50">
              Covered by Your Household
            </h2>
            {/* Members ride on the owner's subscription (read-time bundling),
                so their own row may still read `trialing`/`cancelled`. Surface
                the effective state — Active — so the member isn't confused by
                a personal trial countdown that doesn't gate their access. */}
            <span className={`text-xs px-2 py-0.5 rounded-full border ${TONE_CLS.ok}`}>
              Active
            </span>
          </div>
          <p className="text-sm text-gray-600 dark:text-ink-50/80 leading-relaxed mb-4">
            Your Compound access is active — it&apos;s included with{" "}
            {ownerName ? `${ownerName}'s` : "your household's"} subscription, so
            there&apos;s nothing separate to pay here.
          </p>
          {subEndsAt && (
            <p className="text-sm text-gray-500 dark:text-ink-50/65">
              Your individual subscription is scheduled to end on{" "}
              <strong className="text-brand-black dark:text-ink-50">{subEndsAt}</strong> and
              won&apos;t renew — you won&apos;t be charged after that date.
            </p>
          )}
          {sub?.billing_customer_ref && (
            <div className="mt-4">
              <BillingPortalButton />
            </div>
          )}
        </Card>

        <div className="bg-stone-50 dark:bg-ink-750/40 border border-stone-200 dark:border-white/5 rounded-2xl p-6">
          <h3 className="text-sm font-semibold text-brand-black dark:text-ink-50 mb-1">
            Need to Manage Billing on Your Own?
          </h3>
          <p className="text-sm text-gray-600 dark:text-ink-50/80 leading-relaxed">
            If you leave the household you can start your own individual plan.{" "}
            <Link href="/pricing" className="text-brand-green font-medium hover:underline">
              See pricing
            </Link>
            .
          </p>
        </div>

        <ClientInvoicesCard invoices={invoices} />
      </div>
    );
  }

  // Show the upsell banner only to monthly subscribers who haven't dismissed.
  const showAnnualUpsell =
    sub?.plan === "monthly"
    && (sub?.status === "active" || sub?.status === "trialing")
    && annualDismissed !== "1";

  // Capture time once. Date.now() is intentional here — server components
  // render once per request, so there's no re-render purity concern.
  // eslint-disable-next-line react-hooks/purity -- server component
  const nowMs = Date.now();
  const isTrialExpired =
    sub?.status === "trialing" &&
    !!sub.trial_ends_at &&
    new Date(sub.trial_ends_at).getTime() < nowMs;

  // An expired trial still reads `trialing` in the DB until the daily cron
  // flips it, so surface the effective state ("Trial expired", red) rather
  // than the raw "Trial" (green) label which misleadingly implies it's live.
  const statusMeta = isTrialExpired
    ? { label: "Trial Expired", tone: "bad" as const }
    : sub
    ? STATUS_LABELS[sub.status]
    : null;
  const trialEndsAtFormatted = sub?.trial_ends_at
    ? new Date(sub.trial_ends_at).toLocaleDateString("en-US", { timeZone: tz })
    : null;
  const hasBillingCustomer = !!sub?.billing_customer_ref;
  // NB: `past_due` is deliberately NOT here. A past_due subscription is still
  // LIVE in Paddle (dunning is retrying it) — the fix is to update the card on
  // the EXISTING sub via the portal. Routing past_due through checkout would
  // create a SECOND Paddle subscription and double-bill (the old one keeps
  // dunning). They land on the "Manage Billing" portal branch below, with the
  // past_due alert already shown above.
  const needsCheckout =
    !hasBillingCustomer ||
    sub?.status === "cancelled" ||
    isTrialExpired;

  // Store-billed (0149): a LIVE Apple-billed sub is managed in the App Store —
  // no Paddle checkout (double-bill), no portal/cancel/change-plan (the row
  // has no Paddle refs). The API routes 409 `store_billed` behind this too.
  const isStoreBilled =
    sub != null &&
    sub.billing_provider !== "paddle" &&
    ["active", "trialing", "past_due", "paused"].includes(sub.status);

  // Scheduled cancel-at-period-end: status is still active/trialing but the
  // subscription won't renew. Show "Cancels on <date>" + a resume nudge
  // instead of the misleading "Renews <date>".
  const isPendingCancellation =
    (sub?.status === "active" || sub?.status === "trialing") &&
    sub?.cancel_at_period_end === 1;
  const endsAtRaw = sub?.cancel_at ?? sub?.current_period_ends_at ?? null;
  const endsAtFormatted = endsAtRaw
    ? new Date(endsAtRaw).toLocaleDateString("en-US", { timeZone: tz })
    : null;

  return (
    <div className="max-w-2xl mx-auto px-4 sm:px-6 lg:px-0 py-8 space-y-6">
      <SettingsSubpageHeader title="Billing & Subscription" />

      {showAnnualUpsell && (
        <AnnualUpsellBanner initialDismissed={false} tier={sub?.plan_tier === "plus" ? "plus" : "base"} />
      )}

      {checkout === "success" && (
        <Alert variant="success">
          Checkout complete — thanks! Your subscription is being activated.
        </Alert>
      )}
      {checkout === "cancelled" && (
        <Alert variant="warning">
          Checkout was cancelled. You can start again any time.
        </Alert>
      )}

      {sub?.status === "past_due" && (
        <Alert variant="danger">
          Your most recent payment didn&apos;t go through. Update your payment method below to keep your account active.
        </Alert>
      )}

      {isTrialExpired && (
        <Alert variant="danger">
          Your free trial ended{trialEndsAtFormatted ? ` on ${trialEndsAtFormatted}` : ""}, so
          your access is paused. Subscribe below to pick up right where you left off — your data
          and setup are still here.
        </Alert>
      )}

      {sub?.status === "paused" && (
        <Alert variant="warning">
          <div className="space-y-3">
            <p>
              Your subscription is <strong>paused</strong> — you&apos;re not being billed, and
              your data is kept safe. Resume any time to get back in.
            </p>
            {/* Resume calls the Paddle API — a store-billed pause resumes in the store. */}
            {!isStoreBilled && <ResumeSubscriptionButton />}
          </div>
        </Alert>
      )}

      {isPendingCancellation && (
        <Alert variant="warning">
          Your subscription is set to cancel{endsAtFormatted ? ` on ${endsAtFormatted}` : " at the end of the billing period"}{" "}
          and won&apos;t renew. You keep full access until then. Changed your mind? Use{" "}
          <span className="font-semibold">Manage Billing</span> below to resume.
        </Alert>
      )}

      {/* Current plan */}
      <Card bordered className="p-6">
        <h2 className="text-sm font-bold text-brand-black dark:text-ink-50 mb-4">Current Plan</h2>
        {sub ? (
          <dl className="text-sm space-y-2">
            <div className="flex justify-between">
              <dt className="text-gray-500 dark:text-ink-50/65">Plan</dt>
              <dd className="text-brand-black dark:text-ink-50 font-medium">{sub.plan.replace(/_/g, " ").replace(/\b\w/g, c => c.toUpperCase())}</dd>
            </div>
            <div className="flex justify-between items-center">
              <dt className="text-gray-500 dark:text-ink-50/65">Tier</dt>
              <dd>
                {sub.plan_tier === "plus" ? (
                  <span className="inline-flex items-center rounded-full bg-gradient-gold px-2 py-0.5 text-xs font-bold text-white">Plus</span>
                ) : (
                  <span className="text-brand-black dark:text-ink-50 font-medium">Base</span>
                )}
              </dd>
            </div>
            <div className="flex justify-between items-center">
              <dt className="text-gray-500 dark:text-ink-50/65">Status</dt>
              <dd>
                <span className={`text-xs px-2 py-0.5 rounded-full border ${statusMeta ? TONE_CLS[statusMeta.tone] : "bg-stone-100 text-stone-700"}`}>
                  {statusMeta?.label ?? sub.status}
                </span>
              </dd>
            </div>
            {trialEndsAtFormatted && (
              <div className="flex justify-between">
                <dt className="text-gray-500 dark:text-ink-50/65">
                  {isTrialExpired ? "Trial ended" : "Trial ends"}
                </dt>
                <dd className={`font-medium ${isTrialExpired ? "text-rose-700 dark:text-rose-400" : "text-brand-black dark:text-ink-50"}`}>
                  {trialEndsAtFormatted}
                </dd>
              </div>
            )}
            {sub.current_period_ends_at && (
              <div className="flex justify-between">
                <dt className="text-gray-500 dark:text-ink-50/65">
                  {isPendingCancellation ? "Cancels on" : "Renews"}
                </dt>
                <dd className={`font-medium ${isPendingCancellation ? "text-amber-700 dark:text-amber-400" : "text-brand-black dark:text-ink-50"}`}>
                  {(isPendingCancellation && endsAtFormatted)
                    ? endsAtFormatted
                    : new Date(sub.current_period_ends_at).toLocaleDateString("en-US", { timeZone: tz })}
                </dd>
              </div>
            )}
          </dl>
        ) : (
          <p className="text-sm text-gray-500 dark:text-ink-50/65">No subscription on file.</p>
        )}
      </Card>

      {/* Action */}
      <Card bordered className="p-6">
        {isStoreBilled ? (
          sub?.billing_provider === "google" ? (
            <>
              <h2 className="text-sm font-bold text-brand-black dark:text-ink-50 mb-3">
                Billed Through Google Play
              </h2>
              <p className="text-sm text-gray-500 dark:text-ink-50/65 leading-relaxed">
                Your Compound subscription was purchased in the Android app, so Google Play
                handles the billing. To change your plan, update your payment method, or
                cancel, open the <span className="font-semibold">Play Store app &rarr; your
                profile &rarr; Payments &amp; subscriptions &rarr; Subscriptions</span> on
                your Android device. Changes you make there show up here automatically.
              </p>
            </>
          ) : (
            <>
              <h2 className="text-sm font-bold text-brand-black dark:text-ink-50 mb-3">
                Billed Through the Apple App Store
              </h2>
              <p className="text-sm text-gray-500 dark:text-ink-50/65 leading-relaxed">
                Your Compound subscription was purchased in the iOS app, so Apple handles the
                billing. To change your plan, update your payment method, or cancel, open{" "}
                <span className="font-semibold">Settings &rarr; your name &rarr; Subscriptions</span>{" "}
                on your iPhone (or the App Store app &rarr; your profile &rarr; Subscriptions).
                Changes you make there show up here automatically.
              </p>
            </>
          )
        ) : needsCheckout ? (
          <>
            <h2 className="text-sm font-bold text-brand-black dark:text-ink-50 mb-3">
              {sub?.status === "past_due"   ? "Update Your Payment Method"
               : sub?.status === "cancelled" ? "Welcome Back — Pick Up Where You Left Off"
               : isTrialExpired              ? "Your Free Trial Has Ended"
               :                              "Subscribe to Compound"}
            </h2>
            <p className="text-sm text-gray-500 dark:text-ink-50/65 mb-5 leading-relaxed">
              {sub?.status === "cancelled"
                ? "Your data is still here — everything you set up before is waiting. Reactivate to regain access."
                : isTrialExpired
                ? "Your data and setup are preserved. Subscribe to pick up right where you left off."
                : "Choose your plan below — you'll go to our secure checkout, and you can cancel anytime."}
            </p>
            <CheckoutButtons />
          </>
        ) : (
          <>
            <h2 className="text-sm font-bold text-brand-black dark:text-ink-50 mb-3">Manage Billing</h2>
            <p className="text-sm text-gray-500 dark:text-ink-50/65 mb-5 leading-relaxed">
              Open the billing portal to update your payment method or view your Compound subscription invoices.
            </p>
            <BillingPortalButton />
            {/* In-place plan switch (monthly↔annual). The portal can't switch
                plans, so we drive it through /api/billing/change-plan. Only for
                a real, LIVE (active/trialing) subscription — a past_due sub
                isn't "live" to changeConsumerPlan, so the switch would just
                error; that user fixes their card via the portal first. */}
            {!isPendingCancellation && sub?.status !== "paused" && sub?.status !== "past_due" &&
              sub?.billing_subscription_ref &&
              (sub.plan === "monthly" || sub.plan === "annual") && (
              <>
                <ChangePlanButton currentPlan={sub.plan as "monthly" | "annual"} />
                <ChangeTierButton
                  currentTier={sub.plan_tier === "plus" ? "plus" : "base"}
                  currentPlan={sub.plan as "monthly" | "annual"}
                />
              </>
            )}
            {!isPendingCancellation && sub?.status !== "paused" && sub?.billing_subscription_ref && (
              <div className="mt-4 pt-4 border-t border-stone-100 dark:border-white/8">
                {/* Pre-cancellation screen (Gap 5): states what's lost and what's
                    kept before the reason/pause/confirm flow. */}
                <Link
                  href="/app/settings/cancel"
                  className="text-sm text-gray-500 dark:text-ink-50/65 underline underline-offset-2 hover:text-rose-700 dark:hover:text-rose-400 min-h-11 inline-flex items-center px-2"
                >
                  Cancel Subscription
                </Link>
              </div>
            )}
          </>
        )}
      </Card>

      <ClientInvoicesCard invoices={invoices} />
    </div>
  );
}
