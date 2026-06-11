import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/auth/server";
import { getEnvAsync } from "@/lib/cf-context";
import { dbGetCoachSettings } from "@/lib/budget-methods/coach-settings";
import { getAvailableBudgetMethods } from "@/lib/budget-methods/availability";
import PageShell from "@/components/app/PageShell";
import PageHeader from "@/components/app/PageHeader";
import MethodologySettingsForm from "./MethodologySettingsForm";

export const metadata: Metadata = {
  title: "Coach · Methodology",
  robots: { index: false, follow: false },
};

export const dynamic = "force-dynamic";

/**
 * /coach/settings/methodology — the coach's default budget method for new
 * clients + the "let clients choose" toggle. Changing the default never
 * cascades onto existing clients (specs/budget-methods.md); it applies to
 * new invites and new direct connections only.
 */
export default async function CoachMethodologySettingsPage() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const env = await getEnvAsync();
  const profile = await env.DB_CORE
    .prepare("SELECT role FROM profiles WHERE id = ? LIMIT 1")
    .bind(user.id)
    .first<{ role: string | null }>();
  if (profile?.role !== "coach" && profile?.role !== "admin") redirect("/app");

  const [settings, availableMethods] = await Promise.all([
    dbGetCoachSettings(env.DB_CORE, user.id),
    getAvailableBudgetMethods(env),
  ]);

  return (
    <PageShell width="standard">
      <PageHeader eyebrow="Coach · Settings" title="Methodology" />
      <p className="text-sm text-gray-500 dark:text-ink-50/65 -mt-4 mb-8">
        <Link href="/coach/settings" className="font-semibold text-brand-green dark:text-emerald-400 hover:underline">← All settings</Link>
      </p>
      <MethodologySettingsForm
        initialDefaultMethod={settings.defaultBudgetMethod}
        initialAllowClientChoice={settings.allowClientChoice}
        availableMethods={availableMethods}
      />
    </PageShell>
  );
}
