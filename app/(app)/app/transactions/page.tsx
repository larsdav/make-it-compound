import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getRequestUser } from "@/lib/auth/request-user";
import { getEnvAsync } from "@/lib/cf-context";
import { ledgerForUser } from "@/lib/db/ledger";
import { withD1Retry } from "@/lib/db/session-db";
import { getAccountsLiteForScope } from "@/lib/accounts-cache";
import { getCategoriesForScope, pickerCategories } from "@/lib/categories-cache";
import { getHouseholdReadScope, householdScopeSql } from "@/lib/household";
import { r2Url } from "@/lib/r2-public-url";
import PageShell from "@/components/app/PageShell";
import PageHeader from "@/components/app/PageHeader";
import Card from "@/components/ui/Card";
import EmptyState from "@/components/ui/EmptyState";
import Button from "@/components/ui/Button";
import Alert from "@/components/ui/Alert";
import TransactionFilters from "./TransactionFilters";
import TransactionList from "./TransactionList";
import SmartSearchResults from "./SmartSearchResults";
import ReceiptInboxStrip from "./ReceiptInboxStrip";
import ActionsMenu from "./ActionsMenu";
import SuggestionBanner from "./SuggestionBanner";
import SuggestedTransfersCard from "./SuggestedTransfersCard";
import AttentionStack, { type AttentionItem } from "./AttentionStack";
import ProactiveHint from "@/components/app/ProactiveHint";
import { getDismissedHints, HINT_KEYS } from "@/lib/hints";
import { getRecurringMerchantBadges } from "@/lib/recurring";
import { getMethodPageContext, framedMethod } from "@/lib/budget-methods/page-context";
import { resolveTransactionMappings, listAssignableBuckets } from "@/lib/budget-methods/mapping";
import { dbListCategoryLinks } from "@/lib/budget-methods/category-links";
import { BUDGET_METHOD_INFO } from "@/lib/budget-methods/types";
import { countAttachmentsForTransactions } from "@/lib/transactions/attachments";
import { searchReceiptItems } from "@/lib/transactions/receipt-item-search";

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

  // 24-month hot window: transactions older than this live only in R2 (see
  // specs/data-lifecycle-and-retention.md). The interactive list + FTS search
  // read the hot D1 table only, so a view whose entire date range predates the
  // cutoff will always come back empty here — the rows exist, just in cold
  // storage. `HOT_WINDOW_MONTHS` mirrors TRANSACTION_HOT_WINDOW_MONTHS in
  // src/workers/cron/daily.ts. `upperBound` is the newest date the current view
  // can show (custom `to`, else the active month's end); when it's at or before
  // the cutoff the view is entirely archived, so we point the user to Export.
  const HOT_WINDOW_MONTHS = 24;
  const cutoff = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - HOT_WINDOW_MONTHS, 1))
    .toISOString().slice(0, 10); // YYYY-MM-01
  const upperBound = dateTo ?? (crossMonth ? undefined : monthEnd);
  const rangeIsArchived = !!upperBound && upperBound < cutoff;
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
  // Receipt line-item matches (2026-07-16): a search also finds transactions
  // whose RECEIPT lists a matching item ("protein shake" → the Costco
  // charge). Cross-DB (attachments live in DB_CORE), so ids are OR'd in;
  // the map feeds the per-row "Receipt: …" hint. Best-effort.
  let receiptMatches = new Map<string, string>();
  if (q) {
    receiptMatches = await searchReceiptItems(env, scope.userIds, q).catch(() => new Map<string, string>());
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
    const receiptIds = [...receiptMatches.keys()];
    if (tokens.length > 0 && receiptIds.length > 0) {
      const ftsScope = householdScopeSql(scope, "user_id");
      filters.push(
        `(id IN (SELECT transaction_id FROM transactions_fts WHERE transactions_fts MATCH ? AND ${ftsScope.whereClause})
          OR id IN (${receiptIds.map(() => "?").join(",")}))`,
      );
      params.push(tokens.join(" "), ...ftsScope.binds, ...receiptIds);
    } else if (tokens.length > 0) {
      const ftsScope = householdScopeSql(scope, "user_id");
      filters.push(
        `id IN (SELECT transaction_id FROM transactions_fts WHERE transactions_fts MATCH ? AND ${ftsScope.whereClause})`,
      );
      params.push(tokens.join(" "), ...ftsScope.binds);
    } else if (receiptIds.length > 0) {
      filters.push(`id IN (${receiptIds.map(() => "?").join(",")})`);
      params.push(...receiptIds);
    }
  }
  const whereSql = filters.join(" AND ");

  // Accounts + categories come from KV-cached helpers (10min and 1hr TTLs).
  // Two round-trips replaced by KV reads on the hot path.

  // All independent reads fan out in parallel. Profiles (household name
  // labels) and transfer_pairs (suggested-transfer badge) used to run
  // sequentially around the big Promise.all; folding them in shaves two
  // round-trips off TTFB.
  // The un-caught DB_CORE queries below (profiles, splits) get withD1Retry:
  // they're page-critical (no .catch fallback), so a transient D1 backend
  // blip would otherwise fail the whole render (2026-07-22 Sentry event).
  // The ledger queries need no manual wrap — ledgerForUser() returns a
  // retryingBinding, which would nest retries (3×3 attempts) if wrapped again.
  const otherIds = scope.isShared ? scope.userIds.filter((id) => id !== userId) : [];
  const profilesPromise = otherIds.length > 0
    ? withD1Retry(() => env.DB_CORE
        .prepare(`SELECT id, full_name, avatar_r2_key FROM profiles WHERE id IN (${otherIds.map(() => "?").join(",")})`)
        .bind(...otherIds)
        .all<{ id: string; full_name: string | null; avatar_r2_key: string | null }>())
    : Promise.resolve({ results: [] as { id: string; full_name: string | null; avatar_r2_key: string | null }[] });

  // `user_id` is selected (not just the txn ids) so the result also answers
  // "does the CALLER specifically have any pending suggestions" below —
  // reusing this one query lets the SuggestedTransfersCard attention item
  // become `known` up front instead of guessing/measuring (see attentionItems).
  const transferPairsPromise = scope.userIds.length > 0
    ? ledgerForUser(userId, env)
        .prepare(
          `SELECT user_id, outflow_txn_id, inflow_txn_id FROM transfer_pairs
           WHERE user_id IN (${scope.userIds.map(() => "?").join(",")}) AND status = 'suggested'`,
        )
        .bind(...scope.userIds)
        .all<{ user_id: string; outflow_txn_id: string | null; inflow_txn_id: string | null }>()
    : Promise.resolve({ results: [] as { user_id: string; outflow_txn_id: string | null; inflow_txn_id: string | null }[] });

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

  // Method framing kicks off NOW, concurrent with the main fan-out — only
  // the per-row mapping resolution actually needs the page's txn ids, so
  // the context + assignable buckets + category links resolve while the
  // transaction list is still loading instead of serially after it.
  const methodCtxPromise = getMethodPageContext(env, userId);
  const bucketsAndLinksPromise = methodCtxPromise
    .then(async (ctx) => {
      const m = framedMethod(ctx);
      if (m !== "zero_based" && m !== "fifty_thirty_twenty" && m !== "custom" && m !== "envelope") {
        return { options: [] as { id: string; name: string }[], links: [] as Awaited<ReturnType<typeof dbListCategoryLinks>> };
      }
      const [options, links] = await Promise.all([
        listAssignableBuckets(env, ctx.budgetOwnerId, m).catch(() => []),
        dbListCategoryLinks(env.DB_CORE, ctx.budgetOwnerId, m).catch(() => []),
      ]);
      return { options, links };
    })
    .catch(() => ({ options: [] as { id: string; name: string }[], links: [] as Awaited<ReturnType<typeof dbListCategoryLinks>> }));

  const [
    accountsLite,
    cachedCategories,
    txnsRes,
    recurringSet,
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
    // "Recurring" row badge — KV-cached merchant set (25h, busted with the
    // other txn-derived caches); was a 1,000-row ledger scan per render.
    getRecurringMerchantBadges(userId, env).catch(() => [] as string[]),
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

  // Display name + avatar lookup for household-shared transaction rows.
  // Members other than the caller get an attribution avatar chip in the UI
  // (and the row renders read-only). Avatar key → absolute R2 URL; null when
  // the member hasn't uploaded one (the chip falls back to initials).
  const memberInfo: Record<string, { name: string; avatarUrl: string | null }> = {};
  for (const p of profilesRes.results ?? []) {
    memberInfo[p.id] = {
      name:      p.full_name ?? "Household member",
      avatarUrl: p.avatar_r2_key ? r2Url(p.avatar_r2_key) : null,
    };
  }

  // Suggested-transfer hint: every txn id that's part of a pending
  // (status='suggested') transfer_pair row for any user in the scope.
  // Powers the inline "Looks like a transfer" badge on TransactionRow.
  const suggestedTransferIds = new Set<string>();
  for (const p of transferPairsRes.results ?? []) {
    if (p.outflow_txn_id) suggestedTransferIds.add(p.outflow_txn_id);
    if (p.inflow_txn_id)  suggestedTransferIds.add(p.inflow_txn_id);
  }

  // How many of those suggested pairs belong to the CALLER (not just any
  // household member) — same status='suggested' filter SuggestedTransfersCard's
  // own listSuggestedPairs(userId, …) uses, so "> 0 here" exactly predicts
  // "renders non-null there" without re-querying. Powers the `known` flag on
  // the suggested-transfers attention item below.
  const ownSuggestedTransferCount = (transferPairsRes.results ?? [])
    .filter((p) => p.user_id === userId).length;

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
  const pageTxnIds = txnsBase.map((t) => t.id);
  // Batched receipt-attachment counts for the page's rows — drives each
  // row's 📎 badge. Best-effort: a failure just means no badges this render,
  // never a page error (mirrors the other .catch(() => …) fallbacks above).
  const attachmentCountsPromise = countAttachmentsForTransactions(env, pageTxnIds).catch(() => new Map<string, number>());
  const splitsPromise = (async () => {
    const byTxn: Record<string, TxnSplit[]> = {};
    if (pageTxnIds.length === 0) return byTxn;
    const splitScope = householdScopeSql(scope, "user_id");
    // Chunk to stay under SQLite's ~999 host-parameter ceiling. PAGE_SIZE is
    // 50 so this is one round-trip in practice.
    for (let i = 0; i < pageTxnIds.length; i += 500) {
      const chunk = pageTxnIds.slice(i, i + 500);
      const ph = chunk.map(() => "?").join(",");
      const { results } = await withD1Retry(() => env.DB_CORE
        .prepare(
          `SELECT transaction_id, category_id, amount_cents, note
           FROM transaction_splits
           WHERE ${splitScope.whereClause}
             AND transaction_id IN (${ph})
           ORDER BY rowid ASC`,
        )
        .bind(...splitScope.binds, ...chunk)
        .all<RawSplit>());
      for (const s of results ?? []) {
        const cat = s.category_id ? catById.get(s.category_id) ?? null : null;
        (byTxn[s.transaction_id] ??= []).push({
          category_id: s.category_id,
          category_name: cat?.name ?? null,
          category_icon: cat?.icon ?? null,
          category_color: cat?.color ?? null,
          amount_cents: s.amount_cents,
          note: s.note,
        });
      }
    }
    return byTxn;
  })();

  // ── Method bucket chips (method-aware surfaces) ───────────────────────────
  // For mapping-table methods (zero-based / 50/30/20 / custom / envelope)
  // resolve each page row's bucket so the list shows the same assignment the
  // method dashboard does. Mapping rows persist under the budget OWNER's
  // user_id (Gap 2), so the lookup keys off the owner. Plan-ahead's inferred
  // fixed/day-to-day split is dashboard-only (inference, not assignment),
  // and PYF deliberately has no per-transaction method metadata — both skip.
  // The context/buckets/links promises were issued before the main fan-out;
  // only the per-row mapping lookup waits on the txn ids — it runs
  // concurrently with the splits query above.
  const methodCtx = await methodCtxPromise;
  const pageMethod = framedMethod(methodCtx);
  const isMappingMethod =
    pageMethod === "zero_based" ||
    pageMethod === "fifty_thirty_twenty" ||
    pageMethod === "custom" ||
    pageMethod === "envelope";
  const [splitsByTxn, mappings, bucketsAndLinks, attachmentCounts] = await Promise.all([
    splitsPromise,
    isMappingMethod
      ? resolveTransactionMappings(env, methodCtx.budgetOwnerId, pageTxnIds, pageMethod)
          .catch(() => new Map<string, { bucketOrCategory: string | null; bucketOrCategoryId: string | null }>())
      : Promise.resolve(new Map<string, { bucketOrCategory: string | null; bucketOrCategoryId: string | null }>()),
    bucketsAndLinksPromise,
    attachmentCountsPromise,
  ]);
  const txns = txnsBase.map((t) => ({ ...t, splits: splitsByTxn[t.id] ?? [] }));
  // Plain object so it serializes cleanly across the RSC boundary into the
  // client TransactionList (a Map isn't a valid prop value).
  const attachmentCountsObj = Object.fromEntries(attachmentCounts);
  const receiptMatchesObj = Object.fromEntries(receiptMatches);

  const methodBuckets: Record<string, string> = {};
  // Current assignment TARGET ids (what the chip's picker preselects) and
  // the assignable options — both empty for non-mapping methods.
  const methodBucketIds: Record<string, string> = {};
  // Ledger-category→bucket links (migration 0098) — drive the chip's
  // "Always put <category> in <bucket>" offer and the auto-assign toast.
  const categoryLinks: Record<string, string> = {};
  for (const [id, m] of mappings) {
    if (m.bucketOrCategory) methodBuckets[id] = m.bucketOrCategory;
    if (m.bucketOrCategoryId) methodBucketIds[id] = m.bucketOrCategoryId;
  }
  const methodBucketOptions = bucketsAndLinks.options;
  for (const l of bucketsAndLinks.links) categoryLinks[l.categoryId] = l.targetId;
  const methodLabel = pageMethod ? BUDGET_METHOD_INFO[pageMethod].name : null;

  // Already decrypted by getAccountsLiteForUser.
  const decryptedAccounts = accountsLite;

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

  // ── "Attention" slot (UI consolidation) ───────────────────────────────
  // Up to five independent banners used to stack above the list. Bundle
  // them into one AttentionStack in priority order — only the top-priority
  // item that actually has something to show is visible by default, the
  // rest sit behind a "+N more suggestions" toggle. Each item's own
  // render/visibility logic is unchanged; only where/how they're displayed
  // changes.
  //
  // Every one of these is only ever pushed once the server already knows
  // it's non-empty (the `if` guard above each push IS the emptiness check)
  // — so they all carry `known: true` and AttentionStack trusts that outright
  // instead of measuring the DOM, killing the stacked hydration flash
  // entirely on a typical (non-search) page load. SuggestedTransfersCard used
  // to be the one exception — it's a plain async Server Component (never
  // client-side, despite what an older version of this comment said), but it
  // was rendered unconditionally with no cheap way to know ahead of time
  // whether it'd render anything. `ownSuggestedTransferCount` (derived above
  // from the transferPairsPromise query this page already issues) closes that
  // gap for free — no extra D1 round trip — so it's `known` too now.
  // SmartSearchResults (2026-07-14) now renders unconditionally — its idle
  // state is a row of example-query chips (discoverability is the point),
  // so it's no longer gated on `q` and lives outside the AttentionStack
  // priority slot entirely (it would otherwise permanently claim the top
  // slot and bury the other banners behind "+N more"). See the component's
  // own doc comment for the full state machine.
  const attentionItems: AttentionItem[] = [];
  if (uncategorizedCount > 0 && category !== "uncategorized") {
    attentionItems.push({
      key: "uncategorized-nudge",
      known: true,
      node: (
        <Link
          href={`/app/transactions?${new URLSearchParams({
            ...(from && to ? { from, to } : crossMonth ? { all: "1" } : { month: activeMonth }),
            ...(account ? { account } : {}),
            category: "uncategorized",
          }).toString()}`}
          className="block hover:opacity-90 transition-opacity"
        >
          <Alert variant="warning" icon={<span className="text-base" aria-hidden="true">🏷️</span>}>
            <div className="flex items-center justify-between gap-3">
              <span>
                <span className="font-semibold">{uncategorizedCount}</span>{" "}
                transaction{uncategorizedCount === 1 ? "" : "s"} need{uncategorizedCount === 1 ? "s" : ""} a category
              </span>
              <span className="text-sm font-semibold shrink-0">Review →</span>
            </div>
          </Alert>
        </Link>
      ),
    });
  }
  if (ownSuggestedTransferCount > 0) {
    attentionItems.push({
      key: "suggested-transfers",
      known: true,
      // Still async (its own render does the full pair + txn-detail lookup
      // via listSuggestedPairs) — but now only invoked when we already know
      // from the query above that it has something to show, so the common
      // "no pending suggestions" case skips this component (and its 2
      // queries) entirely instead of rendering it just to get back null.
      node: <SuggestedTransfersCard userId={userId} />,
    });
  }
  if (topSuggestion) {
    attentionItems.push({
      key: "suggestion-banner",
      known: true,
      node: (
        <SuggestionBanner
          merchantLabel={topSuggestion.merchantLabel}
          categoryName={topSuggestion.categoryName}
          categoryId={topSuggestion.categoryId}
          ids={topSuggestion.ids}
        />
      ),
    });
  }
  if (txns.some((t) => t.ai_confidence === "low") && !dismissedHints.has(HINT_KEYS.lowAiConfidence)) {
    attentionItems.push({
      key: "low-ai-hint",
      known: true,
      node: (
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
      ),
    });
  }

  return (
    <PageShell width="standard" className="space-y-6">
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

      {/* Receipt inbox — capture-first receipts awaiting a transaction
          match. Self-contained (fetches its own data); renders nothing
          during its own initial load, then either the empty-state "Add
          receipt" row or the full card. See the component doc comment. */}
      <ReceiptInboxStrip />

      {/* Smart (AI) search — always rendered; idle state is example chips,
          not gated on `q` (see the component doc comment). Sits outside
          AttentionStack on purpose, see the comment above attentionItems. */}
      <SmartSearchResults query={q ?? ""} />

      {/* Consolidated "attention" slot — see attentionItems above. Only the
          highest-priority banner that has something to show is visible by
          default; the rest sit behind a "+N more suggestions" toggle. */}
      <AttentionStack items={attentionItems} />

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
            memberInfo={memberInfo}
            suggestedTransferIds={new Set()}
            attachmentCounts={attachmentCountsObj}
            receiptMatches={receiptMatchesObj}
          />
          <Card bordered className="mt-4">
            {rangeIsArchived ? (
              <EmptyState
                icon={<span className="w-12 h-12 rounded-2xl bg-stone-100 dark:bg-ink-750 flex items-center justify-center text-2xl">🗄️</span>}
                title="These transactions are archived"
                description="Transactions older than 24 months are moved to long-term storage and aren't shown in the list. You can still download them, and their monthly totals stay in your reports."
                action={
                  <Button
                    href={`/api/transactions/export?month=${activeMonth}`}
                    variant="secondary"
                    size="sm"
                  >
                    Export {activeMonth} as CSV
                  </Button>
                }
              />
            ) : (
              <EmptyState
                icon={<span className="w-12 h-12 rounded-2xl bg-stone-100 dark:bg-ink-750 flex items-center justify-center text-2xl">📋</span>}
                title={q || account || category || from || to || all ? "No results match your filters" : "No transactions yet"}
                description={q || account || category || from || to || all ? "Try adjusting the month, search, or account filter." : "Add your first transaction or change the month above."}
                action={
                  q || account || category || from || to || all ? (
                    <Button
                      href={`/app/transactions${month ? `?month=${month}` : ""}`}
                      variant="secondary"
                      size="sm"
                    >
                      Clear filters
                    </Button>
                  ) : (
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled
                      className="pointer-events-none"
                    >
                      ↑ Use the &quot;Add Transaction&quot; button above
                    </Button>
                  )
                }
              />
            )}
          </Card>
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
            memberInfo={memberInfo}
            suggestedTransferIds={suggestedTransferIds}
            methodBuckets={methodBuckets}
            methodBucketIds={methodBucketIds}
            methodBucketOptions={methodBucketOptions}
            methodKey={isMappingMethod ? pageMethod : null}
            methodLabel={methodLabel}
            categoryLinks={categoryLinks}
            attachmentCounts={attachmentCountsObj}
            receiptMatches={receiptMatchesObj}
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
              <div className="flex flex-col items-center gap-2">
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
