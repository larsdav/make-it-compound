import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getRequestUser } from "@/lib/auth/request-user";
import { getEnvAsync } from "@/lib/cf-context";
import SettingsForm from "../SettingsForm";
import SettingsSubpageHeader from "@/components/app/SettingsSubpageHeader";
import BecomeCoachCard from "@/components/settings/BecomeCoachCard";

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
      <SettingsSubpageHeader title="Account" />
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
        avatarKey={profile?.avatar_r2_key ?? null}
      />

      {profile?.role === "customer" && <BecomeCoachCard />}
    </div>
  );
}
