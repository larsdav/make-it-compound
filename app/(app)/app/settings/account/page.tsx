import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getRequestUser } from "@/lib/auth/request-user";
import { getEnvAsync } from "@/lib/cf-context";
import SettingsForm from "../SettingsForm";
import AvatarUpload from "@/components/app/AvatarUpload";
import Card from "@/components/ui/Card";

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
              avatar_r2_key, role, preferred_timezone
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
      preferred_timezone:    string | null;
    }>();

  return (
    <div className="max-w-2xl mx-auto px-4 sm:px-6 lg:px-0 space-y-6">
      <Link
        href="/app/settings"
        className="inline-flex items-center gap-1 text-sm text-gray-500 dark:text-ink-50/60 hover:text-brand-black dark:hover:text-ink-50 transition-colors"
      >
        <span aria-hidden="true">←</span>
        All settings
      </Link>
      <Card bordered className="p-6">
        <h2 className="text-sm font-bold text-brand-black dark:text-ink-50 mb-5">Profile</h2>
        <div className="mb-5 pb-5 border-b border-stone-100 dark:border-white/8">
          <p className="text-xs font-semibold text-gray-600 dark:text-ink-50/65 uppercase tracking-wider mb-2">Picture</p>
          <AvatarUpload
            currentAvatarKey={profile?.avatar_r2_key ?? null}
            email={user.email ?? ""}
            fullName={profile?.full_name ?? null}
          />
        </div>
        <div className="mb-5 pb-5 border-b border-stone-100 dark:border-white/8">
          <p className="text-xs font-semibold text-gray-600 dark:text-ink-50/65 uppercase tracking-wider mb-1">Email</p>
          <p className="text-sm text-brand-black dark:text-ink-50">{user.email}</p>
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
          preferredTimezone={profile?.preferred_timezone ?? null}
        />
      </Card>

      {profile?.role === "customer" && (
        <Card bordered className="p-6 flex items-center justify-between gap-4">
          <div>
            <p className="text-sm font-semibold text-brand-black dark:text-ink-50">Are You a Financial Coach?</p>
            <p className="text-xs text-gray-500 dark:text-ink-50/65 mt-0.5">
              Get a read-only dashboard for every client and manage your whole practice in one place.
            </p>
          </div>
          <Link
            href="/coaches/apply"
            className="shrink-0 text-xs font-semibold text-brand-green hover:underline"
          >
            Apply for Compound for Coaches →
          </Link>
        </Card>
      )}
    </div>
  );
}
