import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/auth/server";
import { getEnvAsync } from "@/lib/cf-context";
import { getMethodPageContext, framedMethod } from "@/lib/budget-methods/page-context";
import { getBudgetOwnerId } from "@/lib/budget-methods/household";
import { listMerchantAutomapEntries } from "@/lib/budget-methods/merchant-automap";
import Heading from "@/components/ui/Heading";
import MerchantAutomapManager from "./MerchantAutomapManager";

export const metadata: Metadata = { title: "Auto-Categorization", robots: { index: false, follow: false } };

// The merchant auto-map overrides only affect the four mapping-based methods'
// auto-categorization, so only surface the manager for those.
const MAPPING_METHODS = ["envelope", "zero_based", "fifty_thirty_twenty", "custom"];

export default async function AutoCategorizePage() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/login");
  const env = await getEnvAsync();

  const methodCtx = await getMethodPageContext(env, user.id).catch(() => null);
  const method = methodCtx !== null ? framedMethod(methodCtx) : null;
  const showMerchantAutomap = method !== null && MAPPING_METHODS.includes(method);
  const merchantAutomapEntries = showMerchantAutomap
    ? await listMerchantAutomapEntries(env.DB_CORE, await getBudgetOwnerId(env, user.id)).catch(() => [])
    : [];

  return (
    <div className="max-w-3xl mx-auto px-4 sm:px-6 lg:px-4 py-8 space-y-6">
      <div>
        <p className="text-xs font-bold text-brand-gold uppercase tracking-widest mb-1">Settings</p>
        <Heading level={2}>Never auto-categorize</Heading>
        <p className="text-sm text-gray-500 dark:text-ink-50/65 mt-1">
          Some stores (like Amazon) sell across so many categories that no single budget
          envelope or category is ever right. These merchants are left for you to assign on
          each transaction instead of being guessed automatically.
        </p>
      </div>
      {showMerchantAutomap ? (
        <MerchantAutomapManager initial={merchantAutomapEntries} />
      ) : (
        <div className="rounded-2xl border border-stone-200/70 dark:border-white/8 bg-stone-50 dark:bg-ink-750 px-5 py-4">
          <p className="text-sm text-gray-600 dark:text-ink-50/80">
            Your current budget method doesn&apos;t auto-categorize transactions into budget
            buckets, so there&apos;s nothing to exclude here. Switch to a category- or
            envelope-based method to manage this.
          </p>
        </div>
      )}
    </div>
  );
}
