import type { Metadata } from "next";
import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { redirect } from "next/navigation";

export const metadata: Metadata = {
  title: "Billing",
  robots: { index: false, follow: false },
};

/**
 * STUB — Section 5 of the SaaS pivot replaces this with the Stripe Customer
 * Portal link plus a status banner. For now this exists so a past_due gate
 * has somewhere to land, and so the future settings nav has a stable URL.
 */
export default async function BillingPage() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/auth/sign-in");

  const { data: sub } = await supabase
    .from("subscriptions")
    .select("plan, status, trial_ends_at, current_period_ends_at")
    .eq("user_id", user.id)
    .maybeSingle();

  return (
    <div className="max-w-2xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-6">
      <div>
        <p className="text-xs font-bold text-brand-gold uppercase tracking-widest mb-1">Settings</p>
        <h1 className="text-2xl font-bold text-brand-black dark:text-white">Billing</h1>
      </div>

      <div className="bg-white dark:bg-gray-900 rounded-2xl shadow-sm dark:shadow-none p-6">
        <h2 className="text-sm font-bold text-brand-black dark:text-white mb-4">Current plan</h2>
        {sub ? (
          <dl className="text-sm space-y-2">
            <div className="flex justify-between">
              <dt className="text-slate-500 dark:text-slate-400">Plan</dt>
              <dd className="text-brand-black dark:text-white font-medium">{sub.plan}</dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-slate-500 dark:text-slate-400">Status</dt>
              <dd className="text-brand-black dark:text-white font-medium">{sub.status}</dd>
            </div>
            {sub.trial_ends_at && (
              <div className="flex justify-between">
                <dt className="text-slate-500 dark:text-slate-400">Trial ends</dt>
                <dd className="text-brand-black dark:text-white font-medium">
                  {new Date(sub.trial_ends_at).toLocaleDateString()}
                </dd>
              </div>
            )}
            {sub.current_period_ends_at && (
              <div className="flex justify-between">
                <dt className="text-slate-500 dark:text-slate-400">Next renewal</dt>
                <dd className="text-brand-black dark:text-white font-medium">
                  {new Date(sub.current_period_ends_at).toLocaleDateString()}
                </dd>
              </div>
            )}
          </dl>
        ) : (
          <p className="text-sm text-slate-500 dark:text-slate-400">
            No subscription on file. Please refresh — we&apos;ll set one up automatically.
          </p>
        )}
      </div>

      <div className="bg-white dark:bg-gray-900 rounded-2xl shadow-sm dark:shadow-none p-6">
        <h2 className="text-sm font-bold text-brand-black dark:text-white mb-2">Manage billing</h2>
        <p className="text-sm text-slate-500 dark:text-slate-400 leading-relaxed mb-4">
          Self-serve billing management is coming soon. To update your payment
          method, change plan, or cancel, please get in touch.
        </p>
        <Link
          href="/contact"
          className="inline-block px-4 py-2 bg-brand-green text-white rounded-xl text-sm font-semibold hover:bg-brand-green/90 transition-colors"
        >
          Contact us
        </Link>
      </div>
    </div>
  );
}
