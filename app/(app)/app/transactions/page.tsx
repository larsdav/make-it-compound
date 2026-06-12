import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getRequestUser } from "@/lib/auth/request-user";
import { getEnvAsync } from "@/lib/cf-context";
import { ledgerForUser } from "@/lib/db/ledger";
import { getAccountsLiteForScope } from "@/lib/accounts-cache";
import { getCategoriesForScope, pickerCategories } from "@/lib/categories-cache";
import { getHouseholdReadScope, householdScopeSql } from "@/lib/household";
import PageShell from "@/components/app/PageShell";
import PageHeader from "@/components/app/PageHeader";
import TransactionFilters from "./TransactionFilters";
import TransactionList from "./TransactionList";
import SmartSearchResults from "./SmartSearchResults";
import ActionsMenu from "./ActionsMenu";
import SuggestionBanner from "./SuggestionBanner";
import SuggestedTransfersCard from "./SuggestedTransfersCard";
import ProactiveHint from "@/components/app/ProactiveHint";
import { getDismissedHints, HINT_KEYS } from "@/lib/hints";
import { getMethodPageContext, framedMethod } from "@/lib/budget-methods/page-context";
import { resolveTransactionMappings, listAssignableBuckets } from "@/lib/budget-methods/mapping";
import { dbListCategoryLinks } from "@/lib/budget-methods/category-links";
import { BUDGET_METHOD_INFO } from "@/lib/budget-methods/types";

export const metadata: Metadata = {
  title: "Transactions",
  robots: { index: false, follow: false },
};

const PAGE_SIZE = 50;

export default async function TransactionsPage({
  searchParams,
}: {
  searchParams: Promise<{ month?: string; account?: string; q?: string; all?: string; cursor?: string; from?: string; to?: string; category?: string }>;
}) {
  const { month, account, q, all, cursor, from, to, category } = await searchParams;
  const user = await getRequestUser();
  if (!user) redirect("/login");
  const userId = user.id;
  const env = await getEnvAsync();

  // Household-aware read scope. When the caller is in a household we
  // expand reads to the union of all household members' data; mutations
  // remain per-user (server actions in lib/transactions still key off
  // the caller's id). Single-user (no household) just gets [userId].
  const scope = await getHouseholdReadScope(userId, env);

  const now = new Date();
  const activeMonth = month ?? `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
  const [year, mon] = activeMonth.split("-").map(Number) as [number, number];
  const monthStart  = `${year}-${String(mon).padStart(2, "0")}-01`;
  const monthEnd    = new Date(year, mon, 0).toISOString().split("T")[0]!;
  const crossMonth  = all === "1";
  // Custom date range overrides month picker when both from+to are set
  const dateFrom = from ?? (crossMonth ? undefined : monthStart);
  const dateTo   = to   ?? (crossMonth ? undefined : monthEnd);
  // Cursor pagination: opaque base64 cursor encodes (date, id) of the
  // last row from the previous page. We page on `(date, id) < (cd, cid)`
  // ordered by `date DESC, id DESC` so the composite index on
  // (user_id, date) does the heavy lifting and we never pay OFFSET scan.
  let cursorDate: string | null = null;
  let cursorId: string | null = null;
  if (cursor) {
    try {
      const decoded = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")) as { d?: string; i?: string };
      if (typeof decoded.d === "string" && typeof decoded.i === "string") {
        cursorDate = decoded.d;
        cursorId = decoded.i;
      }
    } catch { /* invalid cursor → start from the top */ }
  }

  const threeMonthsAgo = new Date(now.getFullYear(), now.getMonth() - 2, 1).toISOString().split("T")[0]!;

  type RawTxn = {
    id: string;
    user_id: string;
    date: string;
    name: string;
    merchant_name: string | null;
    merchant_name_normalized: string | null;
    amount_cents: number;
    pending: number;
    notes: string | null;
    category_id: string | null;
    account_id: string;
    is_manual: number;
    ai_confidence: "high" | "medium" | "low" | null;
    merchant_logo_url: string | null;
    excluded_from_rate: number;
  };

  // Build the dynamic transaction query for compound-ledger. Reads
  // expand to the household scope; the FTS subquery uses the same
  // scope so search results match the main filter.
  const txnScope = householdScopeSql(scope, "user_id");
  const filters: string[] = [txnScope.whereClause];
  const params: unknown[] = [...txnScope.binds];
  if (dateFrom) { filters.push("date >= ?"); params.push(dateFrom); }
  if (dateTo)   { filters.push("date <= ?"); params.push(dateTo); }
  if (account)  { filters.push("account_id = ?"); params.push(account); }
  // category=uncategorized → rows with no category. Any other non-empty
  // value is treated as a category id.
  if (category === "uncategorized") {
    filters.push("category_id IS NULL");
  } else if (category) {
    filters.push("category_id = ?");
    params.push(category);
  }
  if (cursorDate && cursorId) {
    // Composite cursor: paginate on (date, id) < (cursorDate, cursorId)
    // matching the ORDER BY date DESC, id DESC below. id breaks ties for
    // same-day rows so we never skip or repeat one.
    filters.push("(date < ? OR (date = ? AND id < ?))");
    params.push(cursorDate, cursorDate, cursorId);
  }
  if (q) {
    // FTS5 search against transactions_fts. Strip non-word chars (FTS5
    // operator characters), split on whitespace, wrap each token in `*`
    // for prefix matching so "starb" matches "Starbucks".
    const tokens = q
      .replace(/[^\w\s]/g, " ")
      .split(/\s+/)
      .filter((t) => t.length > 0)
      .map((t) => `${t}*`);
    if (tokens.length > 0) {
      const ftsScope = householdScopeSql(scope, "user_id");
      filters.push(
        `id IN (SELECT transaction_id FROM transactions_fts WHERE transactions_fts MATCH ? AND ${ftsScope.whereClause})`,
      );
      params.push(tokens.join(" "), ...ftsScope.binds);
    }
  }
  const whereSql = filters.join(" AND ");

  // Accounts + categories come from KV-cached helpers (10min and 1hr TTLs).
  // Two round-trips replaced by KV reads on the hot path.
  const recurringScope = householdScopeSql(scope, "user_id");

  // All independent reads fan out in parallel. Profiles (household name
  // labels) and transfer_pairs (suggested-transfer badge) used to run
  // sequentially around the big Promise.all; folding them in shaves two
  // round-trips off TTFB.
  const otherIds = scope.isShared ? scope.userIds.filter((id) => id !== userId) : [];
  const profilesPromise = otherIds.length > 0
    ? env.DB_CORE
        .prepare(`SELECT id, full_name FROM profiles WHERE id IN (${otherIds.map(() => "?").join(",")})`)
        .bind(...otherIds)
        .all<{ id: string; full_name: string | null }>()
    : Promise.resolve({ results: [] as { id: string; full_name: string | null }[] });

  const transferPairsPromise = scope.userIds.length > 0
    ? ledgerForUser(userId, env)
        .prepare(
          `SELECT outflow_txn_id, inflow_txn_id FROM transfer_pairs
           WHERE user_id IN (${scope.userIds.map(() => "?").join(",")}) AND status = 'suggested'`,
        )
        .bind(...scope.userIds)
        .all<{ outflow_txn_id: string | null; inflow_txn_id: string | null }>()
    : Promise.resolve({ results: [] as { outflow_txn_id: string | null; inflow_txn_id: string | null }[] });

  const monthsPromise = ledgerForUser(userId, env)
    .prepare(
      `SELECT DISTINCT substr(date, 1, 7) AS month
       FROM transactions WHERE ${txnScope.whereClause}
       ORDER BY month DESC LIMIT 24`,
    )
    .bind(...txnScope.binds)
    .all<{ month: string }>();

  // Count of uncategorized rows in the active window (date range + account
  // filter, NOT the search/cursor/category filters) — powers the
  // "N need a category" nudge. Scoped to the same window the user is
  // looking at so the count matches what they'd see when they tap through.
  const uncatFilters: string[] = [txnScope.whereClause, "category_id IS NULL"];
  const uncatParams: unknown[] = [...txnScope.binds];
  if (dateFrom) { uncatFilters.push("date >= ?"); uncatParams.push(dateFrom); }
  if (dateTo)   { uncatFilters.push("date <= ?"); uncatParams.push(dateTo); }
  if (account)  { uncatFilters.push("account_id = ?"); uncatParams.push(account); }
  const uncatCountPromise = ledgerForUser(userId, env)
    .prepare(`SELECT COUNT(*) AS c FROM transactions WHERE ${uncatFilters.join(" AND ")}`)
    .bind(...uncatParams)
    .first<{ c: number }>();

  const [
    accountsLite,
    cachedCategories,
    txnsRes,
    recurringRes,
    dismissedHints,
    profilesRes,
    transferPairsRes,
    monthsRes,
    uncatCountRes,
  ] = await Promise.all([
    getAccountsLiteForScope(scope.userIds, env),
    getCategoriesForScope(scope.userIds, env),
    ledgerForUser(userId, env)
      .prepare(
        `SELECT id, user_id, date, name, merchant_name, merchant_name_normalized, amount_cents, pending, notes,
                category_id, account_id, is_manual, ai_confidence, merchant_logo_url, excluded_from_rate
         FROM transactions WHERE ${whereSql}
         ORDER BY date DESC, id DESC
         LIMIT ?`,
      )
      .bind(...params, PAGE_SIZE)
      .all<RawTxn>(),
    ledgerForUser(userId, env)
      .prepare(
        // LIMIT 1000 to defend against blow-up on large users — the recurring
        // detector only needs distinct merchant×month tuples and a few
        // thousand rows is plenty even for a heavy spender.
        `SELECT name, merchant_name, amount_cents, date FROM transactions
         WHERE ${recurringScope.whereClause} AND date >= ? AND amount_cents > 0
         ORDER BY date DESC LIMIT 1000`,
      )
      .bind(...recurringScope.binds, threeMonthsAgo)
      .all<{ name: string; merchant_name: string | null; amount_cents: number; date: string }>(),
    getDismissedHints(userId, env).catch(() => new Set<string>()),
    profilesPromise,
    transferPairsPromise,
    monthsPromise,
    uncatCountPromise,
  ]);

  const uncategorizedCount = uncatCountRes?.c ?? 0;

  // Full list (archived + every household member) — resolution only. The
  // pickers below get activeCats so archived categories can't be re-offered.
  const allCategories = cachedCategories;
  const activeCats = pickerCategories(allCategories);
  const recurringData = recurringRes.results ?? [];

  // Display-name lookup for household-shared transaction rows. Members
  // other than the caller get a "Shared from X" badge in the UI.
  const memberNames: Record<string, string> = {};
  for (const p of profilesRes.results ?? []) {
    if (p.full_name) memberNames[p.id] = p.full_name;
  }

  // Suggested-transfer hint: every txn id that's part of a pending
  // (status='suggested') transfer_pair row for any user in the scope.
  // Powers the inline "Looks like a transfer" badge on TransactionRow.
  const suggestedTransferIds = new Set<string>();
  for (const p of transferPairsRes.results ?? []) {
    if (p.outflow_txn_id) suggestedTransferIds.add(p.outflow_txn_id);
    if (p.inflow_txn_id)  suggestedTransferIds.add(p.inflow_txn_id);
  }

  // Hydrate join shapes the rendering code expects.
  const catById = new Map(allCategories.map((c) => [c.id, c]));
  const accountById = new Map(accountsLite.map((a) => [a.id, a]));
  type TxnSplit = {
    category_id: string | null;
    category_name: string | null;
    category_icon: string | null;
    category_color: string | null;
    amount_cents: number;
    note: string | null;
  };
  const txnsBase = (txnsRes.results ?? []).map((t) => {
    const cat = t.category_id ? catById.get(t.category_id) ?? null : null;
    const acc = accountById.get(t.account_id) ?? null;
    return {
      ...t,
      pending: t.pending === 1,
      is_manual: t.is_manual === 1,
      excluded_from_rate: t.excluded_from_rate === 1,
      categories: cat ? { name: cat.name, color: cat.color, icon: cat.icon } : null,
      accounts: acc ? { name: acc.name, mask: acc.mask } : null,
      splits: [] as TxnSplit[],
    };
  });

  // ── Splits ────────────────────────────────────────────────────────────────
  // transaction_splits lives in compound-core (the parent txn is in ledger).
  // Load the splits for the rows on THIS page only, then attach them so the
  // row can render its category breakdown instead of a bare "Uncategorized".
  // Without this the split is saved but invisible — the parent's category_id
  // is nulled on split, so the row would otherwise look uncategorized.
  type RawSplit = { transaction_id: string; category_id: string | null; amount_cents: number; note: string | null };
  const splitsByTxn: Record<string, TxnSplit[]> = {};
  const pageTxnIds = txnsBase.map((t) => t.id);
  if (pageTxnIds.length > 0) {
    const splitScope = householdScopeSql(scope, "user_id");
    // Chunk to stay under SQLite's ~999 host-parameter ceiling. PAGE_SIZE is
    // 50 so this is one round-trip in practice.
    for (let i = 0; i < pageTxnIds.length; i += 500) {
      const chunk = pageTxnIds.slice(i, i + 500);
      const ph = chunk.map(() => "?").join(",");
      const { results } = await env.DB_CORE
        .prepare(
          `SELECT transaction_id, category_id, amount_cents, note
           FROM transaction_splits
           WHERE ${splitScope.whereClause}
             AND transaction_id IN (${ph})
           ORDER BY rowid ASC`,
        )
        .bind(...splitScope.binds, ...chunk)
        .all<RawSplit>();
      for (const s of results ?? []) {
        const cat = s.category_id ? catById.get(s.category_id) ?? null : null;
        (splitsByTxn[s.transaction_id] ??= []).push({
          category_id: s.category_id,
          category_name: cat?.name ?? null,
          category_icon: cat?.icon ?? null,
          category_color: cat?.color ?? null,
          amount_cents: s.amount_cents,
          note: s.note,
        });
      }
    }
  }
  const txns = txnsBase.map((t) => ({ ...t, splits: splitsByTxn[t.id] ?? [] }));

  // ── Method bucket chips (method-aware surfaces) ───────────────────────────
  // For mapping-table methods (zero-based / 50/30/20 / custom / envelope)
  // resolve each page row's bucket so the list shows the same assignment the
  // method dashboard does. Mapping rows persist under the budget OWNER's
  // user_id (Gap 2), so the lookup keys off the owner. Plan-ahead's inferred
  // fixed/day-to-day split is dashboard-only (inference, not assignment),
  // and PYF deliberately has no per-transaction method metadata — both skip.
  const methodCtx = await getMethodPageContext(env, userId);
  const pageMethod = framedMethod(methodCtx);
  const methodBuckets: Record<string, string> = {};
  // Current assignment TARGET ids (what the chip's picker preselects) and
  // the assignable options — both empty for non-mapping methods.
  const methodBucketIds: Record<string, string> = {};
  let methodBucketOptions: { id: string; name: string }[] = [];
  const isMappingMethod =
    pageMethod === "zero_based" ||
    pageMethod === "fifty_thirty_twenty" ||
    pageMethod === "custom" ||
    pageMethod === "envelope";
  // Ledger-category→bucket links (migration 0098) — drive the chip's
  // "Always put <category> in <bucket>" offer and the auto-assign toast.
  const categoryLinks: Record<string, string> = {};
  if (isMappingMethod) {
    const [mappings, options, links] = await Promise.all([
      resolveTransactionMappings(env, methodCtx.budgetOwnerId, txns.map((t) => t.id))
        .catch(() => new Map<string, { bucketOrCategory: string | null; bucketOrCategoryId: string | null }>()),
      listAssignableBuckets(env, methodCtx.budgetOwnerId, pageMethod).catch(() => []),
      dbListCategoryLinks(env.DB_CORE, methodCtx.budgetOwnerId, pageMethod).catch(() => []),
    ]);
    for (const [id, m] of mappings) {
      if (m.bucketOrCategory) methodBuckets[id] = m.bucketOrCategory;
      if (m.bucketOrCategoryId) methodBucketIds[id] = m.bucketOrCategoryId;
    }
    methodBucketOptions = options;
    for (const l of links) categoryLinks[l.categoryId] = l.targetId;
  }
  const methodLabel = pageMethod ? BUDGET_METHOD_INFO[pageMethod].name : null;

  // Already decrypted by getAccountsLiteForUser.
  const decryptedAccounts = accountsLite;

  // Detect recurring: same merchant AND approximately same amount in 2+
  // different calendar months. Merchant-alone was too permissive (3 trips
  // to the same grocery store in different months flagged everything as
  // recurring). The amount bucket is the dollar amount rounded down — a
  // $9.99 sub that ticks to $10.00 once still groups together.
  const buckets: Record<string, Set<string>> = {};
  for (const t of recurringData) {
    // Defensive: legacy or partially-synced rows can have both
    // merchant_name AND name as null. Calling .toLowerCase() on null
    // throws and takes down the whole server-component render
    // (digest 1649254011). Skip those rows.
    const merchant = (t.merchant_name ?? t.name ?? "").toLowerCase().trim();
    if (!merchant) continue;
    const dollars = Math.floor(t.amount_cents / 100);
    const key = `${merchant}|${dollars}`;
    const mo  = t.date.slice(0, 7);
    if (!buckets[key]) buckets[key] = new Set();
    buckets[key].add(mo);
  }
  // A merchant is recurring if ANY (merchant, amount) bucket of that
  // merchant appears in 2+ months. We keep the merchant as the marker so
  // the UI badge logic (matches by merchant lowercase) stays unchanged.
  const recurringMerchants = new Set<string>();
  for (const [key, months] of Object.entries(buckets)) {
    if (months.size < 2) continue;
    const merchant = key.split("|")[0]!;
    recurringMerchants.add(merchant);
  }
  const recurringSet = Array.from(recurringMerchants);

  // Month picker shows only months that ACTUALLY contain transactions.
  // No empty options — if a user backfilled 3 months but skipped a
  // middle month due to bank-side gaps, that empty month doesn't appear.
  // The current month is always included even when empty so the user
  // can land on it after a fresh signup with no syncs yet.
  const monthValues = new Set<string>((monthsRes.results ?? []).map((r) => r.month));
  monthValues.add(`${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`);
  const months = Array.from(monthValues)
    .sort((a, b) => b.localeCompare(a))
    .map((value) => {
      const [y, m] = value.split("-").map(Number) as [number, number];
      const d = new Date(y, m - 1, 1);
      const label = d.toLocaleDateString("en-US", { month: "long", year: "numeric" });
      return { value, label };
    });

  const totalSpend  = txns.filter(t => t.amount_cents > 0).reduce((s, t) => s + t.amount_cents, 0);
  const totalIncome = txns.filter(t => t.amount_cents < 0).reduce((s, t) => s + Math.abs(t.amount_cents), 0);

  const grouped: Record<string, typeof txns> = {};
  for (const t of txns) {
    if (!grouped[t.date]) grouped[t.date] = [];
    grouped[t.date]!.push(t);
  }
  const dates = Object.keys(grouped).sort((a, b) => b.localeCompare(a));

  // ── Smart bulk-suggestion banner ──────────────────────────────────────────
  // Group AI-categorized transactions (confidence in {medium, high}) by
  // (normalized merchant, category_id). When ≥3 share the same pairing,
  // surface a one-tap banner: "12 Starbucks transactions look like Coffee
  // — apply to all?" The bulk-apply path reuses the existing category
  // action so each row goes through the same rule-write + back-apply
  // logic that catches the pass-through-merchant amount-bound case.
  type Suggestion = { merchantKey: string; merchantLabel: string; categoryId: string; categoryName: string; ids: string[] };
  const suggestionMap = new Map<string, Suggestion>();
  for (const t of txns) {
    if (!t.category_id) continue;
    if (t.ai_confidence !== "medium" && t.ai_confidence !== "high") continue;
    const rawMerchant = t.merchant_name ?? t.name ?? "";
    const merchantKey = rawMerchant.toLowerCase().trim();
    if (!merchantKey) continue;
    const key = `${merchantKey}::${t.category_id}`;
    const cat = t.categories;
    const existing = suggestionMap.get(key);
    if (existing) {
      existing.ids.push(t.id);
    } else {
      suggestionMap.set(key, {
        merchantKey,
        merchantLabel: rawMerchant,
        categoryId:    t.category_id,
        categoryName:  cat?.name ?? "this category",
        ids:           [t.id],
      });
    }
  }
  // Only suggest when there's a meaningful batch — and only the top one,
  // to avoid wallpapering the page with banners.
  const topSuggestion = Array.from(suggestionMap.values())
    .filter((s) => s.ids.length >= 3)
    .sort((a, b) => b.ids.length - a.ids.length)[0] ?? null;

  // Duplicate detection: same merchant + same amount within 3 days
  const duplicateIds = new Set<string>();
  for (let i = 0; i < txns.length; i++) {
    for (let j = i + 1; j < txns.length; j++) {
      const a = txns[i]!, b = txns[j]!;
      const dayDiff = Math.abs(new Date(a.date).getTime() - new Date(b.date).getTime()) / 86400000;
      if (dayDiff > 3) break;
      const aKey = (a.merchant_name ?? a.name ?? "").toLowerCase().trim();
      const bKey = (b.merchant_name ?? b.name ?? "").toLowerCase().trim();
      if (!aKey || !bKey) continue;
      if (aKey === bKey && a.amount_cents === b.amount_cents && a.amount_cents > 0) {
        duplicateIds.add(a.id);
        duplicateIds.add(b.id);
      }
    }
  }

  return (
    <PageShell width="standard">
      <PageHeader
        eyebrow="Money"
        title="Transaction History"
        action={
          <ActionsMenu
            month={activeMonth}
            categories={activeCats}
            accounts={decryptedAccounts.map(a => ({ id: a.id, name: a.name, mask: a.mask }))}
            hasTransactions={txns.length > 0}
          />
        }
      />

      <TransactionFilters
        months={months}
        accounts={decryptedAccounts}
        categories={activeCats.map((c) => ({ id: c.id, name: c.name, icon: c.icon }))}
        activeMonth={activeMonth}
        activeAccount={account ?? ""}
        activeCategory={category ?? ""}
        activeSearch={q ?? ""}
        totalIncome={totalIncome}
        totalSpend={totalSpend}
        crossMonth={crossMonth}
        activeFrom={from ?? ""}
        activeTo={to ?? ""}
      />

      {/* Semantic "smart matches" — method-scoped Vectorize search that
          catches what the keyword filter can't (raw Plaid merchant strings).
          Enhancement only: renders nothing on failure. */}
      {q && <SmartSearchResults query={q} />}

      {/* First-time "what is this badge?" hint. Fires when the user first
          sees the ✨ Check category badge on this page. Dismissed
          permanently once they get it. */}
      {txns.some((t) => t.ai_confidence === "low") && !dismissedHints.has(HINT_KEYS.lowAiConfidence) && (
        <ProactiveHint
          hintKey={HINT_KEYS.lowAiConfidence}
          tone="info"
          title="The ✨ Check category badge means we want a second opinion"
          learnMoreHref="/help/categorization-rules"
        >
          A few of your transactions are flagged for review. The auto-categorizer
          wasn&apos;t sure, so we&apos;re asking you. Tap the category and pick the right one
          — Compound will remember the merchant and skip the guess next time.
        </ProactiveHint>
      )}

      {/* Uncategorized nudge — uncategorized spend silently corrupts the
          savings rate, health score, and analytics, so push the user to
          clear it. Hidden when they're already filtered to uncategorized. */}
      {uncategorizedCount > 0 && category !== "uncategorized" && (
        <Link
          href={`/app/transactions?${new URLSearchParams({
            ...(from && to ? { from, to } : crossMonth ? { all: "1" } : { month: activeMonth }),
            ...(account ? { account } : {}),
            category: "uncategorized",
          }).toString()}`}
          className="flex items-center justify-between gap-3 bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800 rounded-2xl px-5 py-3.5 mb-4 hover:border-amber-300 dark:hover:border-amber-700 transition-colors group"
        >
          <span className="flex items-center gap-2.5 text-sm text-amber-900 dark:text-amber-200">
            <span className="text-base">🏷️</span>
            <span>
              <span className="font-semibold">{uncategorizedCount}</span>{" "}
              transaction{uncategorizedCount === 1 ? "" : "s"} need{uncategorizedCount === 1 ? "s" : ""} a category
            </span>
          </span>
          <span className="text-sm font-semibold text-amber-800 dark:text-amber-300 group-hover:underline shrink-0">
            Review →
          </span>
        </Link>
      )}

      {topSuggestion && (
        <SuggestionBanner
          merchantLabel={topSuggestion.merchantLabel}
          categoryName={topSuggestion.categoryName}
          categoryId={topSuggestion.categoryId}
          ids={topSuggestion.ids}
        />
      )}

      <SuggestedTransfersCard userId={userId} />


      {txns.length === 0 ? (
        <div>
          <TransactionList
            grouped={{}}
            dates={[]}
            allCategories={activeCats}
            recurringSet={recurringSet}
            accounts={decryptedAccounts}
            activeMonth={activeMonth}
            duplicateIds={new Set()}
            currentUserId={userId}
            memberNames={memberNames}
            suggestedTransferIds={new Set()}
          />
          <div className="bg-white dark:bg-ink-800 rounded-2xl border border-stone-200/70 dark:border-white/8 shadow-sm dark:shadow-none p-10 text-center mt-4">
            <div className="w-12 h-12 rounded-2xl bg-stone-100 dark:bg-ink-750 flex items-center justify-center mx-auto mb-3 text-2xl">📋</div>
            <p className="text-sm font-semibold text-brand-black dark:text-ink-50 mb-1">No transactions yet</p>
            <p className="text-xs text-gray-500 dark:text-ink-50/65 mb-4 max-w-xs mx-auto">
              {q || account ? "No results match your filters — try adjusting the month or search." : "Add your first transaction or change the month above."}
            </p>
            {!q && !account && (
              <p className="inline-flex items-center gap-1.5 text-sm font-medium text-brand-green dark:text-emerald-400">
                ↑ Use the “Add Transaction” button above
              </p>
            )}
          </div>
        </div>
      ) : (
        <>
          <TransactionList
            grouped={grouped}
            dates={dates}
            allCategories={activeCats}
            recurringSet={recurringSet}
            accounts={decryptedAccounts}
            activeMonth={activeMonth}
            duplicateIds={duplicateIds}
            currentUserId={userId}
            memberNames={memberNames}
            suggestedTransferIds={suggestedTransferIds}
            methodBuckets={methodBuckets}
            methodBucketIds={methodBucketIds}
            methodBucketOptions={methodBucketOptions}
            methodKey={isMappingMethod ? pageMethod : null}
            methodLabel={methodLabel}
            categoryLinks={categoryLinks}
          />

          {/* Cursor pagination: forward-only by design (D1 has no native
              backward seek without an inverse cursor). Showing "Start" +
              "Next" is the common pattern in keyset-paginated UIs; the
              user uses the month picker for jumping around. */}
          {(txns.length === PAGE_SIZE || cursor) && (() => {
            // Preserve EVERY active filter across pagination. Earlier this
            // only carried month/all/q/account and silently dropped
            // category + custom date range when paging.
            const baseParams: Record<string, string> = {};
            if (from && to) { baseParams.from = from; baseParams.to = to; }
            else if (crossMonth) baseParams.all = "1";
            else baseParams.month = activeMonth;
            if (q)        baseParams.q = q;
            if (account)  baseParams.account = account;
            if (category) baseParams.category = category;
            const last = txns[txns.length - 1]!;
            const nextCursor = Buffer.from(JSON.stringify({ d: last.date, i: last.id }), "utf8").toString("base64url");
            return (
              <div className="flex flex-col items-center gap-2 mt-6">
                <p className="text-xs text-gray-500 dark:text-ink-50/65">
                  Showing {txns.length} transaction{txns.length === 1 ? "" : "s"}
                  {cursor ? " on this page" : ""}
                </p>
                <div className="flex items-center justify-center gap-2">
                {cursor && (
                  <Link
                    href={`/app/transactions?${new URLSearchParams(baseParams).toString()}`}
                    className="flex items-center gap-1.5 px-4 py-2 bg-white dark:bg-ink-800 border border-stone-200 dark:border-white/5 rounded-xl text-sm font-medium text-gray-600 dark:text-ink-50/80 hover:border-brand-green hover:text-brand-green transition-colors"
                  >
                    ← Start
                  </Link>
                )}
                {txns.length === PAGE_SIZE && (
                  <Link
                    href={`/app/transactions?${new URLSearchParams({ ...baseParams, cursor: nextCursor }).toString()}`}
                    className="flex items-center gap-1.5 px-4 py-2 bg-white dark:bg-ink-800 border border-stone-200 dark:border-white/5 rounded-xl text-sm font-medium text-gray-600 dark:text-ink-50/80 hover:border-brand-green hover:text-brand-green transition-colors"
                  >
                    Next →
                  </Link>
                )}
                </div>
              </div>
            );
          })()}
        </>
      )}
      {/* Scope the transactions subscription to this user's rows server-side
          so the broadcast itself is filtered, not just RLS at the client. */}
    </PageShell>
  );
}
