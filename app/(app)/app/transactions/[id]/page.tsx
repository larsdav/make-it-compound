import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { z } from "zod";
import { getRequestUser } from "@/lib/auth/request-user";
import { getEnvAsync } from "@/lib/cf-context";
import { getTransactionDetail } from "@/lib/transactions/detail";
import { getHouseholdReadScope, sharedResourceWhere } from "@/lib/household";
import { getCategoriesForScope, pickerCategories } from "@/lib/categories-cache";
import { getMethodPageContext, framedMethod } from "@/lib/budget-methods/page-context";
import { resolveTransactionMapping, listAssignableBuckets } from "@/lib/budget-methods/mapping";
import { dbListCategoryLinks } from "@/lib/budget-methods/category-links";
import { BUDGET_METHOD_INFO } from "@/lib/budget-methods/types";
import { findHsaReimbursableByTransaction } from "@/lib/hsa/vault";
import PageShell from "@/components/app/PageShell";
import PageHeader from "@/components/app/PageHeader";
import TransactionDetailClient, { type MethodProps, type BudgetImpact } from "./TransactionDetailClient";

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

  // Only a settled expense (money actually left the account) can hold an HSA
  // claim — mirrors getTaggableTransaction's own gate. Skip the lookup
  // entirely otherwise instead of paying a query nothing will use.
  const isSettledExpense = detail.amountCents > 0 && !detail.pending;

  // Household read scope (categories picker) and method-page framing both
  // depend only on the caller's id — resolve them concurrently, mirroring
  // the list page's fan-out (app/(app)/app/transactions/page.tsx ~208-225).
  const [scope, methodCtx, isPlus, hsaClaim] = await Promise.all([
    getHouseholdReadScope(user.id, env),
    getMethodPageContext(env, user.id),
    // Receipt AI extraction is Plus-gated (2026-07-15) — the attachments
    // card tailors its copy/scan affordances to the tier.
    import("@/lib/billing/tier").then(({ isPlusTier }) => isPlusTier(user.id, env)).catch(() => false),
    // HSA vault claim on this transaction, if any (2026-07-21) — best-effort,
    // never fails the page.
    isSettledExpense
      ? findHsaReimbursableByTransaction(user.id, env, id).catch(() => null)
      : Promise.resolve(null),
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

  // Budget-impact line (2026-07-15): "This used X% of your <category> budget
  // for <month>." Only meaningful for a single-category expense that still
  // counts toward the budget — skip income, unmapped, one-off, and split
  // rows (split legs each carry their own category, no single % applies).
  // Best-effort — a lookup failure just omits the line, never fails the page.
  let budgetImpact: BudgetImpact | null = null;
  if (
    detail.amountCents > 0 &&
    detail.categoryId &&
    !detail.excludedFromRate &&
    !(detail.splits?.length)
  ) {
    const monthStart = `${detail.date.slice(0, 7)}-01`;
    const bScope = sharedResourceWhere(scope.householdId, user.id);
    const row = await env.DB_CORE
      .prepare(
        `SELECT amount_cents, rollover_cents FROM budgets WHERE ${bScope.sql} AND month = ? AND category_id = ? LIMIT 1`,
      )
      .bind(...bScope.binds, monthStart, detail.categoryId)
      .first<{ amount_cents: number; rollover_cents: number }>()
      .catch(() => null);
    const envelope = row ? row.amount_cents + row.rollover_cents : 0;
    if (row && envelope > 0) {
      const [y, m] = monthStart.split("-").map(Number);
      const monthLabel =
        y && m
          ? new Intl.DateTimeFormat("en-US", { month: "long", year: "numeric" }).format(new Date(y, m - 1, 1))
          : monthStart;
      budgetImpact = {
        percent: Math.round((detail.amountCents / envelope) * 100),
        monthLabel,
      };
    }
  }

  return (
    <PageShell width="standard" className="space-y-6">
      <PageHeader
        eyebrow="Money"
        title="Transaction Details"
        backHref="/app/transactions"
        backLabel="Back to transactions"
      />
      <TransactionDetailClient
        detail={detail}
        categories={categories}
        methodProps={methodProps}
        budgetImpact={budgetImpact}
        isPlus={isPlus}
        hsaClaim={hsaClaim}
      />
    </PageShell>
  );
}
