import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { z } from "zod";
import { getRequestUser } from "@/lib/auth/request-user";
import { getEnvAsync } from "@/lib/cf-context";
import { getTransactionDetail } from "@/lib/transactions/detail";
import { getHouseholdReadScope } from "@/lib/household";
import { getCategoriesForScope, pickerCategories } from "@/lib/categories-cache";
import { getMethodPageContext, framedMethod } from "@/lib/budget-methods/page-context";
import { resolveTransactionMapping, listAssignableBuckets } from "@/lib/budget-methods/mapping";
import { dbListCategoryLinks } from "@/lib/budget-methods/category-links";
import { BUDGET_METHOD_INFO } from "@/lib/budget-methods/types";
import PageShell from "@/components/app/PageShell";
import PageHeader from "@/components/app/PageHeader";
import TransactionDetailClient, { type MethodProps } from "./TransactionDetailClient";

export const metadata: Metadata = {
  title: "Transaction",
  robots: { index: false, follow: false },
};

const idSchema = z.string().uuid();

/**
 * /app/transactions/[id] — single-transaction detail page. Shares the exact
 * read (lib/transactions/detail.ts) the REST mirror (GET
 * /api/transactions/[id]) serves to mobile, so the two clients can never
 * drift on what a "transaction detail" contains (specs/mobile-and-api.md).
 */
export default async function TransactionDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  if (!idSchema.safeParse(id).success) notFound();

  const user = await getRequestUser();
  if (!user) redirect("/login");

  const env = await getEnvAsync();
  const detail = await getTransactionDetail(env, user.id, id);
  if (!detail) notFound();

  // Household read scope (categories picker) and method-page framing both
  // depend only on the caller's id — resolve them concurrently, mirroring
  // the list page's fan-out (app/(app)/app/transactions/page.tsx ~208-225).
  const [scope, methodCtx] = await Promise.all([
    getHouseholdReadScope(user.id, env),
    getMethodPageContext(env, user.id),
  ]);

  // Categories for the editor — active-only OFFERING list (the current
  // category's name/icon/color already comes resolved on `detail.category`,
  // archived included, so it's never looked up from this list).
  const categories = pickerCategories(await getCategoriesForScope(scope.userIds, env));

  // Method-bucket context — mirrors the list page's mapping fan-out
  // (~373-403) exactly: only the four mapping-table methods resolve a
  // per-transaction assignment. Every read here is best-effort — a failure
  // just renders the page without the bucket chip, never a page error.
  const pageMethod = framedMethod(methodCtx);
  const isMappingMethod =
    pageMethod === "zero_based" ||
    pageMethod === "fifty_thirty_twenty" ||
    pageMethod === "custom" ||
    pageMethod === "envelope";

  let methodProps: MethodProps | null = null;
  if (isMappingMethod) {
    const [mapping, options, links] = await Promise.all([
      resolveTransactionMapping(env, methodCtx.budgetOwnerId, id).catch(() => null),
      listAssignableBuckets(env, methodCtx.budgetOwnerId, pageMethod).catch(() => []),
      dbListCategoryLinks(env.DB_CORE, methodCtx.budgetOwnerId, pageMethod).catch(() => []),
    ]);
    const categoryLinks: Record<string, string> = {};
    for (const l of links) categoryLinks[l.categoryId] = l.targetId;
    methodProps = {
      method: pageMethod,
      methodLabel: BUDGET_METHOD_INFO[pageMethod].name,
      options,
      currentId: mapping?.bucketOrCategoryId ?? null,
      currentName: mapping?.bucketOrCategory ?? null,
      categoryLinks,
    };
  }

  return (
    <PageShell width="standard" className="space-y-6">
      <PageHeader
        eyebrow="Money"
        title="Transaction Details"
        backHref="/app/transactions"
        backLabel="Back to transactions"
      />
      <TransactionDetailClient detail={detail} categories={categories} methodProps={methodProps} />
    </PageShell>
  );
}
