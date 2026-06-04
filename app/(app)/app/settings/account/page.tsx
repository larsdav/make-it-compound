import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getRequestUser } from "@/lib/auth/request-user";
import { getEnvAsync } from "@/lib/cf-context";
import SettingsForm from "../SettingsForm";
import AvatarUpload from "@/components/app/AvatarUpload";

export const metadata: Metadata = {
  title: "Account",
  robots: { index: false, follow: false },
};

export default async function AccountSettingsPage() {
  const user = await getRequestUser();
  if (!user) redirect("/login");
  const env = await getEnvAsync();

  const profile = await env.DB_CORE
    .prepare(
      `SELECT full_name, household_size, monthly_income_cents,
              pretax_401k_cents, pretax_match_cents, pretax_hsa_cents, gross_income_cents,
              avatar_r2_key, role
       FROM profiles WHERE id = ? LIMIT 1`,
    )
    .bind(user.id)
    .first<{
      full_name:             string | null;
      household_size:        number | null;
      monthly_income_cents:  number | null;
      pretax_401k_cents:     number | null;
      pretax_match_cents:    number | null;
      pretax_hsa_cents:      number | null;
      gross_income_cents:    number | null;
      avatar_r2_key:         string | null;
      role:                  string | null;
    }>();

  return (
    <div className="max-w-2xl mx-auto px-4 sm:px-6 lg:px-0 space-y-6">
      <div className="bg-white dark:bg-gray-900 rounded-2xl border border-stone-200/70 dark:border-gray-800 shadow-sm dark:shadow-none p-6">
        <h2 className="text-sm font-bold text-brand-black dark:text-white mb-5">Profile</h2>
        <div className="mb-5 pb-5 border-b border-stone-100 dark:border-gray-800">
          <p className="text-xs font-semibold text-slate-600 dark:text-slate-400 uppercase tracking-wider mb-2">Picture</p>
          <AvatarUpload
            currentAvatarKey={profile?.avatar_r2_key ?? null}
            email={user.email ?? ""}
            fullName={profile?.full_name ?? null}
          />
        </div>
        <div className="mb-5 pb-5 border-b border-stone-100 dark:border-gray-800">
          <p className="text-xs font-semibold text-slate-600 dark:text-slate-400 uppercase tracking-wider mb-1">Email</p>
          <p className="text-sm text-brand-black dark:text-white">{user.email}</p>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">Email cannot be changed here. Contact your coach to update it.</p>
        </div>
        <SettingsForm
          fullName={profile?.full_name ?? null}
          householdSize={profile?.household_size ?? null}
          monthlyIncomeCents={profile?.monthly_income_cents ?? null}
          pretax401kCents={profile?.pretax_401k_cents ?? null}
          pretaxMatchCents={profile?.pretax_match_cents ?? null}
          pretaxHsaCents={profile?.pretax_hsa_cents ?? null}
          grossIncomeCents={profile?.gross_income_cents ?? null}
          email={user.email ?? ""}
        />
      </div>

      {profile?.role === "customer" && (
        <div className="bg-white dark:bg-gray-900 rounded-2xl border border-stone-200/70 dark:border-gray-800 shadow-sm dark:shadow-none p-6 flex items-center justify-between gap-4">
          <div>
            <p className="text-sm font-semibold text-brand-black dark:text-white">Are you a financial coach?</p>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Get a read-only dashboard for every client and manage your whole practice in one place.
            </p>
          </div>
          <Link
            href="/coaches/apply"
            className="shrink-0 text-xs font-semibold text-brand-green hover:underline"
          >
            Apply for Compound for Coaches →
          </Link>
        </div>
      )}
    </div>
  );
}
