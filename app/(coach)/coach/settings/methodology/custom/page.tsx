import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/auth/server";
import { getEnvAsync } from "@/lib/cf-context";
import { isCustomEnabled } from "@/lib/budget-methods/availability";
import { dbGetTemplateForCoach } from "@/lib/budget-methods/custom/templates";
import PageShell from "@/components/app/PageShell";
import PageHeader from "@/components/app/PageHeader";
import CustomTemplateBuilder from "./CustomTemplateBuilder";

export const metadata: Metadata = {
  title: "Coach · Custom Method",
  robots: { index: false, follow: false },
};

export const dynamic = "force-dynamic";

/**
 * /coach/settings/methodology/custom — the custom-method template builder
 * (Sprint 4): the coach's own framework name + description and its bucket
 * structure. Gated on the `flag:budget_methodology_custom` KV flag. Editing
 * the template never cascades onto existing clients (they keep their setup
 * snapshots; color is the one live-read field).
 */
export default async function CustomMethodBuilderPage() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const env = await getEnvAsync();
  const [profile, flagEnabled] = await Promise.all([
    env.DB_CORE
      .prepare("SELECT role FROM profiles WHERE id = ? LIMIT 1")
      .bind(user.id)
      .first<{ role: string | null }>(),
    isCustomEnabled(env),
  ]);
  if (profile?.role !== "coach" && profile?.role !== "admin") redirect("/app");
  if (!flagEnabled) redirect("/coach/settings/methodology");

  const template = await dbGetTemplateForCoach(env.DB_CORE, user.id);

  return (
    <PageShell width="wide">
      <PageHeader eyebrow="Coach · Settings" title="Custom method" />
      <p className="text-sm text-gray-500 dark:text-ink-50/65 -mt-4 mb-8">
        <Link href="/coach/settings/methodology" className="font-semibold text-brand-green dark:text-emerald-400 hover:underline">← Methodology</Link>
      </p>
      <CustomTemplateBuilder
        initialTemplate={template ? {
          id:          template.id,
          name:        template.name,
          description: template.description,
          isActive:    template.isActive,
          buckets: template.buckets.map((b) => ({
            id:                  b.id,
            name:                b.name,
            description:         b.description,
            targetType:          b.targetType,
            targetValue:         b.targetValue,
            exampleTransactions: b.exampleTransactions,
            colorRamp:           b.colorRamp,
            sortOrder:           b.sortOrder,
            archived:            b.isArchived,
          })),
        } : null}
      />
    </PageShell>
  );
}
