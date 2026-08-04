"use client";

/**
 * Client half of /app/transactions/[id] — hero, details, category editor,
 * method bucket, splits/transfer/recurring/history cards, note editor, and
 * the one-off + delete actions. Every mutation mirrors the equivalent
 * TransactionRow handler (app/(app)/app/transactions/TransactionRow.tsx) so
 * the two surfaces behave identically; this page just gives one transaction
 * more room (full merchant history, transfer counterpart, recurring stream)
 * than the list row's expanded panel has space for.
 */

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import {
  updateTransactionCategory,
  updateTransactionNote,
  confirmAiCategoryAsRule,
  setTransactionExcludedFromRate,
  deleteTransaction,
  updateManualTransaction,
  splitTransaction,
  unsplitTransaction,
} from "@/app/(app)/actions";
import type { SplitInput } from "@/app/(app)/actions";
import MerchantAvatar from "@/components/app/MerchantAvatar";
import CategoryOptions from "@/components/app/CategoryOptions";
import AttachmentsCard from "./AttachmentsCard";
import HsaClaimCard from "./HsaClaimCard";
import MethodBucketChip, { type MappingMethod } from "../MethodBucketChip";
import { makeSplitRows } from "../TransactionRow";
import Card from "@/components/ui/Card";
import Button from "@/components/ui/Button";
import Select from "@/components/ui/Select";
import Input from "@/components/ui/Input";
import Checkbox from "@/components/ui/Checkbox";
import Dialog from "@/components/ui/Dialog";
import { normalizeMerchant } from "@/lib/merchants/normalize";
import { isPaymentNetwork, isMultiCategoryRetailer } from "@/lib/merchants/variable-spend";
import { recordRecentCategory } from "@/lib/ui/category-sort";
import { logClientError } from "@/lib/log-client";
import type { CategoryLite } from "@/lib/categories-cache";
import type { TransactionDetailResponse } from "@/schemas/api/responses";
import type { HsaReimbursableRow } from "@/lib/mutations/hsa";
import { toastActionError } from "@/lib/errors/stale-deployment";

export interface MethodProps {
  method:       MappingMethod;
  methodLabel:  string | null;
  options:      { id: string; name: string }[];
  currentId:    string | null;
  currentName:  string | null;
  /** Ledger category id → method bucket target id (migration 0098). */
  categoryLinks: Record<string, string>;
}

/** Budget-envelope impact of this single transaction, resolved server-side
 *  (page.tsx) against the budgets row for the transaction's month + category.
 *  Null when there's no budget set for that category/month, or the
 *  transaction doesn't qualify (income, unmapped, one-off, or split). */
export interface BudgetImpact {
  /** Rounded — this transaction's amount as a % of amount_cents + rollover_cents. */
  percent:    number;
  /** "July 2026"-style label for the transaction's month. */
  monthLabel: string;
}

interface Props {
  detail:      TransactionDetailResponse;
  /** Active-only picker list (OFFERING contract) — the current category's
   *  display fields already come resolved on `detail.category`. */
  categories:  CategoryLite[];
  methodProps: MethodProps | null;
  budgetImpact: BudgetImpact | null;
  /** Viewer's tier — receipt AI extraction is Plus-gated (2026-07-15). */
  isPlus: boolean;
  /** Existing HSA vault claim on this transaction, server-resolved
   *  (findHsaReimbursableByTransaction) — null when untagged or not a
   *  settled expense. Compound Plus feature (2026-07-21). */
  hsaClaim: HsaReimbursableRow | null;
}

type CatLike = { id: string; name: string; icon: string | null; color: string | null };

const FREQUENCY_LABELS: Record<string, string> = {
  WEEKLY:       "weekly",
  BIWEEKLY:     "every 2 weeks",
  SEMI_MONTHLY: "twice a month",
  MONTHLY:      "monthly",
  ANNUALLY:     "yearly",
  UNKNOWN:      "on a regular schedule",
};

function fmt(cents: number): string {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(Math.abs(cents) / 100);
}

/** Pick the best name to show. Enrich's clean name > raw Plaid > raw description. */
function displayName(d: { merchantNameNormalized?: string | null; merchantName: string | null; name: string }): string {
  return d.merchantNameNormalized || d.merchantName || d.name;
}

/** "via DoorDash" / "via PayPal" caption when Plaid's counterparties[]
 *  separates the actual merchant (e.g. Burger King) from the platform that
 *  processed the charge — a marketplace (DoorDash) or a pass-through payment
 *  app (PayPal/Venmo/Cash App, 2026-07-22). Null when there's no distinct
 *  platform party, or the platform IS the displayed name (nothing to
 *  disambiguate). */
function marketplaceCaptionFor(
  counterparties: TransactionDetailResponse["counterparties"],
  displayedName: string,
): string | null {
  const platform = counterparties?.find(
    (c) => c.type === "marketplace" || c.type === "payment_app",
  );
  if (!platform || platform.name.toLowerCase() === displayedName.toLowerCase()) return null;
  return platform.name;
}

/** "Online purchase" / "In-store purchase" caption from Plaid's
 *  payment_channel (2026-07-22). 'other'/null (manual + pre-0140 rows) render
 *  nothing — absence of signal, not a third kind of purchase. */
function channelCaptionFor(paymentChannel: string | null | undefined): string | null {
  if (paymentChannel === "online")   return "Online purchase";
  if (paymentChannel === "in store") return "In-store purchase";
  return null;
}

/** "13425 Community Rd #1700 · Poway, CA" — as much as Plaid gave us, most
 *  specific first. Null when Plaid returned no location for this transaction
 *  (common for online purchases, transfers, and pre-migration-0140 rows). */
function locationCaptionFor(location: TransactionDetailResponse["location"]): string | null {
  if (!location) return null;
  const parts: string[] = [];
  if (location.address) {
    parts.push(location.storeNumber ? `${location.address} #${location.storeNumber}` : location.address);
  } else if (location.storeNumber) {
    parts.push(`#${location.storeNumber}`);
  }
  const cityRegion = [location.city, location.region].filter(Boolean).join(", ");
  if (cityRegion) parts.push(cityRegion);
  return parts.length > 0 ? parts.join(" · ") : null;
}

/** Plaid's `website` is a bare domain ("walmart.com") — add a scheme so it's
 *  a valid href. Null when there's no website to link. */
function websiteHrefFor(website: string | null | undefined): string | null {
  if (!website) return null;
  return website.startsWith("http://") || website.startsWith("https://") ? website : `https://${website}`;
}

/** Full "Weekday, Month Day, Year" from a YYYY-MM-DD posting date. Split on
 *  "-" and build a LOCAL date — `new Date("YYYY-MM-DD")` parses as UTC
 *  midnight, which renders as the PREVIOUS day in negative-UTC timezones. */
function formatFullDate(dateStr: string): string {
  const parts = dateStr.split("-").map(Number);
  const [y, m, d] = parts;
  if (!y || !m || !d) return dateStr;
  return new Intl.DateTimeFormat("en-US", { weekday: "long", month: "long", day: "numeric", year: "numeric" })
    .format(new Date(y, m - 1, d));
}

/** Short "Mon D" from a YYYY-MM-DD date — same local-parse rule as above. */
function formatDateShort(dateStr: string): string {
  const parts = dateStr.split("-").map(Number);
  const [y, m, d] = parts;
  if (!y || !m || !d) return dateStr;
  return new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric" }).format(new Date(y, m - 1, d));
}

/** "Mon D, YYYY, h:mm AM/PM" from a full ISO timestamp (createdAt carries a
 *  real timezone-aware instant, unlike the date-only posting date above). */
function formatSyncedAt(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" })
    .format(d);
}

/** Short "Mon YYYY" from a YYYY-MM month key — LOCAL date parse, same rule
 *  as the other date helpers above (never `new Date("YYYY-MM")`). */
function formatMonthLabel(monthKey: string): string {
  const parts = monthKey.split("-").map(Number);
  const [y, m] = parts;
  if (!y || !m) return monthKey;
  return new Intl.DateTimeFormat("en-US", { month: "short", year: "numeric" }).format(new Date(y, m - 1, 1));
}

/** Zero-fills the trailing `windowMonths` months (ending with the current
 *  month) from the server's activity-only `monthly` array, so the mini-chart
 *  always renders a full window with empty bars for quiet months. */
function buildMonthlySeries(
  monthly: NonNullable<TransactionDetailResponse["merchantHistory"]>["monthly"],
  windowMonths: number,
): { month: string; spendCents: number }[] {
  const byMonth = new Map((monthly ?? []).map((m) => [m.month, m.spendCents]));
  const now = new Date();
  const series: { month: string; spendCents: number }[] = [];
  for (let i = windowMonths - 1; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
    series.push({ month: key, spendCents: byMonth.get(key) ?? 0 });
  }
  return series;
}

function accountLine(account: TransactionDetailResponse["account"]): string {
  if (!account) return "—";
  return `${account.institutionName ? `${account.institutionName} ` : ""}${account.name}${account.mask ? ` ••${account.mask}` : ""}`;
}

function categorySourceLine(
  source: TransactionDetailResponse["categorySource"],
  confidence: TransactionDetailResponse["aiConfidence"],
): string {
  switch (source) {
    case "user":   return "Set by you";
    case "rule":   return "Applied automatically by your rule";
    case "ai":     return confidence ? `Categorized by AI (${confidence} confidence)` : "Categorized by AI";
    case "pfc":    return "Suggested from your bank's data";
    case "system": return "Set automatically";
    default:       return "Not categorized yet";
  }
}

function DetailRow({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-3 py-1.5">
      <span className="text-xs font-medium text-gray-500 dark:text-ink-50/65">{label}</span>
      <span className="text-sm text-brand-black dark:text-ink-50 text-right">{value}</span>
    </div>
  );
}

/** Up-to-two-letter initials for the household-member attribution chip's
 *  avatar fallback. Mirrors TransactionRow's `ownerInitials`. */
function ownerInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0]!.slice(0, 2).toUpperCase();
  return (parts[0]![0]! + parts[parts.length - 1]![0]!).toUpperCase();
}

export default function TransactionDetailClient({ detail, categories, methodProps, budgetImpact, isPlus, hsaClaim }: Props) {
  const router = useRouter();
  const [categoryId, setCategoryId] = useState(detail.categoryId ?? "");
  const [notes, setNotes] = useState(detail.notes ?? "");
  const [excludedFromRate, setExcludedFromRate] = useState(detail.excludedFromRate ?? false);
  const [saving, setSaving] = useState(false);
  const [ruleApproved, setRuleApproved] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);

  // Split editor — mirrors TransactionRow's splitMode panel exactly (same
  // rows shape, same must-total guard) so the two surfaces behave identically.
  const [splitMode, setSplitMode] = useState(false);
  const [splits, setSplits] = useState<SplitInput[]>(() => makeSplitRows(detail.amountCents));
  const [splitSaving, setSplitSaving] = useState(false);
  const [unsplitConfirmOpen, setUnsplitConfirmOpen] = useState(false);

  // Manual-transaction edit dialog (isManual + not household-shared only).
  const [editOpen, setEditOpen] = useState(false);
  const [editSaving, setEditSaving] = useState(false);
  const [editName, setEditName] = useState(detail.name);
  const [editDate, setEditDate] = useState(detail.date);
  const [editAmount, setEditAmount] = useState((Math.abs(detail.amountCents) / 100).toFixed(2));
  const [editIsIncome, setEditIsIncome] = useState(detail.amountCents < 0);

  const name = displayName(detail);
  const marketplaceCaption = marketplaceCaptionFor(detail.counterparties, name);
  const locationCaption = locationCaptionFor(detail.location);
  const channelCaption = channelCaptionFor(detail.paymentChannel);
  const websiteHref = websiteHrefFor(detail.website);
  const hasSplits = (detail.splits?.length ?? 0) > 0;
  const foundCategory = categories.find((c) => c.id === categoryId) ?? null;
  const cat: CatLike | null = foundCategory ?? detail.category ?? null;
  const isTransfer = detail.transferPair?.status === "confirmed";
  const txnType = isTransfer ? "Transfer" : detail.amountCents > 0 ? "Expense" : "Income";
  const showRecurringBadge = detail.isRecurring && !detail.recurringStream;
  const showRecurringLink = detail.amountCents > 0;

  const splitTxnCents = Math.abs(detail.amountCents);
  const splitTotal = splits.reduce((s, r) => s + Math.round(parseFloat(r.amount || "0") * 100), 0);
  const splitDiff = splitTotal - splitTxnCents;

  const monthlySeries = detail.merchantHistory?.monthly
    ? buildMonthlySeries(detail.merchantHistory.monthly, detail.merchantHistory.windowMonths)
    : null;
  const monthsWithChartSpend = monthlySeries?.filter((m) => m.spendCents > 0).length ?? 0;
  const showMerchantChart = !!monthlySeries && monthsWithChartSpend >= 2;
  const maxMonthlySpend = monthlySeries ? Math.max(1, ...monthlySeries.map((m) => m.spendCents)) : 1;
  const monthsWithActivity = (detail.merchantHistory?.monthly ?? []).filter((m) => m.spendCents > 0);
  const avgMonthlySpendCents =
    showMerchantChart && monthsWithActivity.length > 0
      ? Math.round((detail.merchantHistory?.spendCents ?? 0) / monthsWithActivity.length)
      : null;

  async function handleCategoryChange(newCatId: string) {
    const prev = categoryId;
    setCategoryId(newCatId);
    setSaving(true);
    let result: Awaited<ReturnType<typeof updateTransactionCategory>>;
    try {
      result = await updateTransactionCategory(detail.id, newCatId || null);
    } catch (e) {
      logClientError("transactions.detail_category_update_failed", e, { module: "transactions.detail" });
      setSaving(false);
      setCategoryId(prev);
      toastActionError(e, "Couldn't reach the server. Please try again.");
      return;
    }
    setSaving(false);
    if ((result as { error?: string } | null)?.error) {
      setCategoryId(prev);
      toast.error("Failed to update category");
      return;
    }
    if (newCatId) recordRecentCategory(newCatId);
    if (newCatId) {
      const pickedCat = categories.find((c) => c.id === newCatId);
      const merchantLabel = detail.merchantName ?? detail.name;
      if (pickedCat) {
        const normalized = normalizeMerchant(detail.merchantName ?? detail.name);
        const isWire = isPaymentNetwork(normalized);
        const isEverythingStore = isMultiCategoryRetailer(normalized);
        const amt = fmt(detail.amountCents);
        const actionLabel = isWire
          ? `Apply to other ${amt} ${merchantLabel} charges`
          : `Apply to all ${merchantLabel}`;
        const successMsg = isWire
          ? `Applied to other ${amt} ${merchantLabel} charges`
          : `Applied to all ${merchantLabel} transactions`;
        const assigned = (result as { methodAssigned?: string } | null)?.methodAssigned;
        toast.success(
          assigned
            ? `${pickedCat.name} set — also assigned to ${assigned}`
            : `${pickedCat.name} set for this transaction`,
          {
            duration: 8000,
            action: isEverythingStore
              ? undefined
              : {
                  label: actionLabel,
                  onClick: async () => {
                    try {
                      const r = await updateTransactionCategory(detail.id, newCatId, true);
                      if ((r as { error?: string } | null)?.error) {
                        toast.error("Could not apply to all");
                        return;
                      }
                      toast.success(successMsg);
                      router.refresh();
                    } catch (err) {
                      toastActionError(err, "Couldn't reach the server. Please try again.");
                    }
                  },
                },
          },
        );
      }
    }
    router.refresh();
  }

  async function approveAiRule() {
    setSaving(true);
    let result: Awaited<ReturnType<typeof confirmAiCategoryAsRule>>;
    try {
      result = await confirmAiCategoryAsRule(detail.id);
    } catch (err) {
      setSaving(false);
      toastActionError(err, "Couldn't reach the server. Please try again.");
      return;
    }
    setSaving(false);
    if ((result as { error?: string } | null)?.error) {
      toast.error("Could not save rule");
      return;
    }
    setRuleApproved(true);
    toast.success("Saved as a rule — future matches auto-categorize the same way.");
    router.refresh();
  }

  async function handleNotesSave() {
    if (notes === (detail.notes ?? "")) return;
    setSaving(true);
    try {
      await updateTransactionNote(detail.id, notes);
    } catch (err) {
      setSaving(false);
      toastActionError(err, "Couldn't save the note. Please try again.");
      return;
    }
    setSaving(false);
    router.refresh();
  }

  async function handleToggleExcludeFromRate() {
    const next = !excludedFromRate;
    const prev = excludedFromRate;
    setExcludedFromRate(next);
    setSaving(true);
    let result: Awaited<ReturnType<typeof setTransactionExcludedFromRate>>;
    try {
      result = await setTransactionExcludedFromRate(detail.id, next);
    } catch (err) {
      setSaving(false);
      setExcludedFromRate(prev);
      toastActionError(err, "Couldn't reach the server. Please try again.");
      return;
    }
    setSaving(false);
    if ((result as { error?: string } | null)?.error) {
      setExcludedFromRate(prev);
      toast.error("Could not update");
      return;
    }
    toast.success(next ? "Marked as a one-off — kept out of your budget and savings rate" : "Counting this in your budget and savings rate again");
    router.refresh();
  }

  async function handleDelete() {
    setDeleting(true);
    let result: Awaited<ReturnType<typeof deleteTransaction>>;
    try {
      result = await deleteTransaction(detail.id);
    } catch (err) {
      setDeleting(false);
      toastActionError(err, "Couldn't reach the server. Please try again.");
      return;
    }
    setDeleting(false);
    if ((result as { error?: string } | null)?.error) {
      toast.error("Could not delete transaction");
      return;
    }
    setDeleteOpen(false);
    toast.success("Transaction deleted");
    router.push("/app/transactions");
  }

  function updateSplit(index: number, field: keyof SplitInput, value: string) {
    setSplits((prev) => prev.map((s, i) => (i === index ? { ...s, [field]: value } : s)));
  }

  function addSplitRow() {
    setSplits((prev) => [...prev, { category_id: null, amount: "0.00", note: "" }]);
  }

  function removeSplitRow(index: number) {
    setSplits((prev) => prev.filter((_, i) => i !== index));
  }

  /** Opens the split editor — prefilled from the saved split rows when one
   *  already exists, otherwise seeded with a balanced two-row default
   *  (mirrors TransactionRow's "Edit split" / "Split transaction" entry
   *  points, which both funnel into this same initializer). */
  function openSplitEditor() {
    setSplits(
      hasSplits
        ? (detail.splits ?? []).map((s) => ({
            category_id: s.categoryId,
            amount: (Math.abs(s.amountCents) / 100).toFixed(2),
            note: s.note ?? "",
          }))
        : makeSplitRows(detail.amountCents),
    );
    setSplitMode(true);
  }

  async function handleSaveSplit() {
    if (splitDiff !== 0) {
      toast.error(`Split amounts must total ${fmt(splitTxnCents)}`);
      return;
    }
    setSplitSaving(true);
    let result: Awaited<ReturnType<typeof splitTransaction>>;
    try {
      result = await splitTransaction(detail.id, splits.map((s) => ({ ...s, category_id: s.category_id || null })));
    } catch (e) {
      logClientError("transactions.detail_split_failed", e, { module: "transactions.detail" });
      setSplitSaving(false);
      toastActionError(e, "Couldn't reach the server. Please try again.");
      return;
    }
    setSplitSaving(false);
    if (result?.error) {
      toast.error(result.error);
      return;
    }
    toast.success("Transaction split");
    setSplitMode(false);
    router.refresh();
  }

  async function handleUnsplit() {
    setUnsplitConfirmOpen(false);
    setSplitSaving(true);
    let result: Awaited<ReturnType<typeof unsplitTransaction>>;
    try {
      result = await unsplitTransaction(detail.id);
    } catch (e) {
      logClientError("transactions.detail_unsplit_failed", e, { module: "transactions.detail" });
      setSplitSaving(false);
      toastActionError(e, "Couldn't reach the server. Please try again.");
      return;
    }
    setSplitSaving(false);
    if (result?.error) {
      toast.error(result.error);
      return;
    }
    toast.success("Split removed");
    setSplitMode(false);
    router.refresh();
  }

  /** Re-seeds the manual-edit form from the current server props (not the
   *  possibly-stale local state left over from a prior open) every time the
   *  dialog opens. */
  function openEditDialog() {
    setEditName(detail.name);
    setEditDate(detail.date);
    setEditAmount((Math.abs(detail.amountCents) / 100).toFixed(2));
    setEditIsIncome(detail.amountCents < 0);
    setEditOpen(true);
  }

  async function handleSaveManualEdit() {
    const trimmedName = editName.trim();
    if (!trimmedName) {
      toast.error("Enter a description.");
      return;
    }
    const amt = parseFloat(editAmount || "0");
    if (!editAmount || !(amt > 0)) {
      toast.error("Enter an amount greater than zero.");
      return;
    }
    setEditSaving(true);
    let result: Awaited<ReturnType<typeof updateManualTransaction>>;
    try {
      result = await updateManualTransaction(detail.id, {
        name: trimmedName,
        date: editDate,
        amount: editAmount,
        isIncome: editIsIncome,
      });
    } catch (e) {
      logClientError("transactions.detail_manual_edit_failed", e, { module: "transactions.detail" });
      setEditSaving(false);
      toastActionError(e, "Couldn't reach the server. Please try again.");
      return;
    }
    setEditSaving(false);
    if ((result as { error?: string } | null)?.error) {
      toast.error((result as { error: string }).error);
      return;
    }
    toast.success("Transaction updated");
    setEditOpen(false);
    router.refresh();
  }

  return (
    <div className="space-y-6">
      {/* ── Hero ───────────────────────────────────────────────────────── */}
      <Card bordered className="p-6 sm:p-8 flex flex-col items-center text-center gap-2">
        <MerchantAvatar
          logoUrl={detail.logoUrl}
          icon={detail.category?.icon ?? "💳"}
          color={detail.category?.color ?? null}
          size="lg"
        />
        <p className={`mt-2 text-3xl font-bold ${detail.amountCents < 0 ? "text-brand-green" : "text-brand-black dark:text-ink-50"}`}>
          {detail.amountCents < 0 ? "+" : ""}{fmt(detail.amountCents)}
        </p>
        <p className="text-lg font-semibold text-brand-black dark:text-ink-50">{name}</p>
        <p className="text-sm text-gray-500 dark:text-ink-50/65">{formatFullDate(detail.date)}</p>

        <div className="flex flex-wrap items-center justify-center gap-2 mt-1">
          {detail.pending && <span className="text-xs text-amber-600 font-medium">Pending</span>}
          {showRecurringBadge && <span className="text-xs text-blue-500 font-medium">↻ Recurring</span>}
          {excludedFromRate && (
            <span
              className="text-xs text-violet-700 dark:text-violet-300 font-medium bg-violet-50 dark:bg-violet-950/30 px-1.5 py-0.5 rounded-md"
              title="Marked as a one-off — left out of your budget categories, savings rate, and budget-health score."
            >
              ⊘ One-off
            </span>
          )}
          {detail.owner && (
            <span
              className="inline-flex items-center gap-1 text-xs font-medium pl-0.5 pr-1.5 py-0.5 rounded-full bg-stone-100 dark:bg-ink-750 text-gray-600 dark:text-ink-50/80"
              title={`Shared from ${detail.owner.name} — read-only for you`}
            >
              {detail.owner.avatarUrl ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={detail.owner.avatarUrl}
                  alt=""
                  width={16}
                  height={16}
                  className="w-4 h-4 rounded-full object-cover bg-stone-200 dark:bg-ink-700"
                  loading="lazy"
                  decoding="async"
                />
              ) : (
                <span
                  aria-hidden="true"
                  className="w-4 h-4 rounded-full bg-brand-green dark:bg-pine-deep text-white text-[8px] font-bold flex items-center justify-center"
                >
                  {ownerInitials(detail.owner.name)}
                </span>
              )}
              <span>{detail.owner.name}</span>
            </span>
          )}
        </div>

        {/* Heuristic-recurring cross-link — the stream-card case gets its own
            link further down; this covers the badge-only case (isRecurring
            true but no stored Plaid stream). Expenses only. */}
        {showRecurringBadge && showRecurringLink && (
          <Link
            href="/app/subscriptions"
            className="text-sm font-medium text-brand-green dark:text-mint hover:underline mt-1"
          >
            View in Subscriptions →
          </Link>
        )}

        {/* Raw bank descriptor, when it differs from the cleaned display name. */}
        {detail.name !== name && (
          <p className="text-xs text-gray-400 dark:text-ink-50/50 italic mt-1">
            Appears on your bank statement as &ldquo;{detail.name}&rdquo;
          </p>
        )}

        {/* Platform/merchant disambiguation (2026-07-21; payment apps
            2026-07-22) — e.g. "via DoorDash"/"via PayPal" when Plaid's
            counterparties[] shows the actual merchant (Burger King)
            separately from the marketplace or payment app that processed
            the charge. */}
        {marketplaceCaption && (
          <p className="text-xs text-gray-400 dark:text-ink-50/50 italic mt-1">
            via {marketplaceCaption}
          </p>
        )}

        {/* Where the charge happened (2026-07-21, Plaid location). Absent for
            online purchases/transfers/manual rows/pre-migration syncs. */}
        {locationCaption && (
          <p className="text-xs text-gray-400 dark:text-ink-50/50 mt-1">
            📍 {locationCaption}
          </p>
        )}

        {/* Online vs. in-store (2026-07-22, Plaid payment_channel) — the
            per-transaction complement to the dashboard's aggregate split.
            Silent for 'other'/manual/pre-0140 rows. */}
        {channelCaption && (
          <p className="text-xs text-gray-400 dark:text-ink-50/50 mt-1">
            {channelCaption}
          </p>
        )}

        {/* Merchant website (2026-07-21, Plaid website). */}
        {websiteHref && (
          <a
            href={websiteHref}
            target="_blank"
            rel="noopener noreferrer"
            className="text-xs font-medium text-brand-green dark:text-mint hover:underline mt-1"
          >
            Visit website →
          </a>
        )}
      </Card>

      {/* ── Details ────────────────────────────────────────────────────── */}
      <Card bordered className="p-5 sm:p-6">
        <h2 className="text-sm font-bold text-brand-black dark:text-ink-50 mb-2">Details</h2>
        <div className="divide-y divide-stone-100 dark:divide-white/8">
          <DetailRow label="Account" value={accountLine(detail.account)} />
          <DetailRow label="Date posted" value={formatFullDate(detail.date)} />
          <DetailRow label="Synced" value={formatSyncedAt(detail.createdAt)} />
          <DetailRow label="Status" value={detail.pending ? "Pending" : "Posted"} />
          <DetailRow label="Type" value={txnType} />
        </div>
      </Card>

      {/* ── Category ───────────────────────────────────────────────────── */}
      <Card bordered className="p-5 sm:p-6">
        <h2 className="text-sm font-bold text-brand-black dark:text-ink-50 mb-3">Category</h2>
        {hasSplits ? (
          <p className="text-sm text-gray-500 dark:text-ink-50/65">
            This transaction is split across categories.
          </p>
        ) : (
          <div className="space-y-2">
            <span
              className="inline-flex items-center text-xs font-medium px-1.5 py-0.5 rounded-md"
              style={{ backgroundColor: cat?.color ? `${cat.color}18` : undefined, color: cat?.color ?? undefined }}
            >
              {cat ? `${cat.icon ? `${cat.icon} ` : ""}${cat.name}` : "Uncategorized"}
            </span>
            <Select
              id="txn-detail-category"
              value={categoryId}
              onChange={(e) => handleCategoryChange(e.target.value)}
              disabled={saving}
            >
              <option value="">Uncategorized</option>
              {categoryId !== "" && !categories.some((c) => c.id === categoryId) && cat && (
                <option value={categoryId}>{cat.icon ? `${cat.icon} ` : ""}{cat.name} (archived)</option>
              )}
              <CategoryOptions categories={categories} />
            </Select>
            <p className="text-xs text-gray-500 dark:text-ink-50/65">
              {categorySourceLine(detail.categorySource, detail.aiConfidence)}
            </p>
            {detail.categorySource === "ai"
              && (detail.aiConfidence === "medium" || detail.aiConfidence === "low")
              && !ruleApproved && (
              <button
                type="button"
                onClick={approveAiRule}
                disabled={saving}
                className="text-xs text-brand-green dark:text-brand-gold-light font-semibold bg-brand-green-light dark:bg-emerald-950/30 hover:bg-emerald-100 dark:hover:bg-emerald-900/40 px-2.5 py-1 rounded-md transition-colors disabled:opacity-50"
              >
                ✓ Looks right — make it a rule
              </button>
            )}
            {budgetImpact && (
              <p className="text-sm text-gray-500 dark:text-ink-50/65 bg-stone-50 dark:bg-ink-750 rounded-lg p-3">
                This used {budgetImpact.percent}% of your {cat?.name ?? "category"} budget for {budgetImpact.monthLabel}.
              </p>
            )}
          </div>
        )}

        {/* Method bucket (mapping-table methods only). */}
        {methodProps && (methodProps.currentName || methodProps.options.length > 0) && (
          <div className="mt-4 pt-4 border-t border-stone-100 dark:border-white/8">
            <p className="text-xs font-semibold text-gray-500 dark:text-ink-50/65 uppercase tracking-wider mb-1.5">
              Budget bucket
            </p>
            <MethodBucketChip
              transactionId={detail.id}
              method={methodProps.method}
              methodLabel={methodProps.methodLabel}
              options={methodProps.options}
              currentId={methodProps.currentId}
              currentName={methodProps.currentName}
              readOnly={false}
              categoryId={categoryId || null}
              categoryName={cat?.name ?? null}
              linkedTargetId={categoryId ? methodProps.categoryLinks[categoryId] ?? null : null}
              merchant={name}
            />
          </div>
        )}
      </Card>

      {/* ── Splits ─────────────────────────────────────────────────────── */}
      {(hasSplits || splitMode) && (
        <Card bordered className="overflow-hidden">
          {!splitMode ? (
            <>
              <h2 className="text-sm font-bold text-brand-black dark:text-ink-50 px-5 sm:px-6 pt-5 sm:pt-6">Split breakdown</h2>
              <div className="divide-y divide-stone-100 dark:divide-white/8 mt-3">
                {(detail.splits ?? []).map((s) => (
                  <div key={s.id} className="px-5 sm:px-6 py-2.5 flex items-center justify-between gap-3">
                    <span className="flex items-center gap-1.5 min-w-0">
                      <span className="text-xs font-medium px-1.5 py-0.5 rounded-md bg-stone-100 dark:bg-ink-750 text-gray-600 dark:text-ink-50/80 shrink-0">
                        {s.categoryIcon ? `${s.categoryIcon} ` : ""}{s.categoryName ?? "Uncategorized"}
                      </span>
                      {s.note && <span className="text-xs text-gray-400 dark:text-ink-50/50 italic truncate">{s.note}</span>}
                    </span>
                    <span className="text-sm font-medium text-brand-black dark:text-ink-50 shrink-0">{fmt(s.amountCents)}</span>
                  </div>
                ))}
              </div>
              <div className="px-5 sm:px-6 py-3 flex flex-wrap items-center gap-3 border-t border-stone-100 dark:border-white/8">
                <Button type="button" variant="secondary" size="sm" onClick={openSplitEditor}>
                  Edit split
                </Button>
                <Button
                  type="button"
                  variant="destructive"
                  size="sm"
                  onClick={() => setUnsplitConfirmOpen(true)}
                  disabled={splitSaving}
                >
                  {splitSaving ? "Removing…" : "Remove split"}
                </Button>
              </div>
            </>
          ) : (
            <div className="px-5 sm:px-6 py-5 space-y-2">
              <div className="flex items-center justify-between mb-1">
                <p className="text-xs font-semibold text-gray-500 dark:text-ink-50/65 uppercase tracking-wider">
                  Split {fmt(splitTxnCents)}
                </p>
                <span className={`text-xs font-semibold ${splitDiff === 0 ? "text-brand-green" : "text-rose-500"}`}>
                  {splitDiff === 0 ? "✓ Balanced" : splitDiff > 0 ? `+${fmt(splitDiff)} over` : `${fmt(Math.abs(splitDiff))} short`}
                </span>
              </div>

              {splits.map((s, i) => (
                <div key={i} className="space-y-1.5 sm:space-y-0 sm:grid sm:grid-cols-[1fr_auto_1fr_auto] sm:gap-2 sm:items-center">
                  <div className="flex gap-2 sm:contents">
                    <select
                      aria-label={`Split ${i + 1} category`}
                      value={s.category_id ?? ""}
                      onChange={(e) => {
                        updateSplit(i, "category_id", e.target.value);
                        if (e.target.value) recordRecentCategory(e.target.value);
                      }}
                      className="flex-1 min-w-0 px-2 py-2 border border-stone-200 dark:border-white/5 rounded-lg text-xs bg-white dark:bg-ink-750 text-brand-black dark:text-ink-50 focus:outline-none focus:ring-1 focus:ring-brand-green"
                    >
                      <option value="">Uncategorized</option>
                      <CategoryOptions categories={categories} />
                    </select>
                    <div className="relative w-24 shrink-0">
                      <span className="absolute left-2 top-1/2 -translate-y-1/2 text-gray-400 text-xs">$</span>
                      <input
                        type="text"
                        inputMode="decimal"
                        value={s.amount}
                        onChange={(e) => updateSplit(i, "amount", e.target.value)}
                        className="w-full pl-5 pr-2 py-2 border border-stone-200 dark:border-white/5 rounded-lg text-xs text-right text-brand-black dark:text-ink-50 dark:bg-ink-750 focus:outline-none focus:ring-1 focus:ring-brand-green"
                      />
                    </div>
                  </div>
                  <div className="flex gap-2 sm:contents">
                    <input
                      type="text"
                      value={s.note}
                      onChange={(e) => updateSplit(i, "note", e.target.value)}
                      placeholder="Note (optional)"
                      maxLength={200}
                      className="flex-1 min-w-0 px-2 py-2 border border-stone-200 dark:border-white/5 rounded-lg text-xs text-brand-black dark:text-ink-50 dark:bg-ink-750 placeholder:text-gray-400 dark:placeholder:text-ink-50/50 focus:outline-none focus:ring-1 focus:ring-brand-green"
                    />
                    <button
                      type="button"
                      onClick={() => removeSplitRow(i)}
                      disabled={splits.length <= 2}
                      aria-label={`Remove split ${i + 1}`}
                      className="min-w-[44px] min-h-[44px] inline-flex items-center justify-center text-gray-300 dark:text-ink-50/40 hover:text-rose-500 disabled:opacity-30 transition-colors shrink-0"
                    >
                      <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                      </svg>
                    </button>
                  </div>
                </div>
              ))}

              <div className="flex items-center justify-between pt-1">
                <button
                  type="button"
                  onClick={addSplitRow}
                  className="flex items-center gap-1 text-xs text-brand-green hover:text-brand-green/80 font-medium transition-colors"
                >
                  <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4v16m8-8H4" />
                  </svg>
                  Add row
                </button>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setSplitMode(false)}
                    className="text-xs text-gray-500 dark:text-ink-50/65 hover:text-brand-black dark:hover:text-ink-50 transition-colors px-3 py-1.5"
                  >
                    Cancel
                  </button>
                  <Button
                    type="button"
                    variant="primary"
                    onClick={handleSaveSplit}
                    loading={splitSaving}
                    disabled={splitDiff !== 0}
                    className="px-4 py-1.5 rounded-xl text-xs"
                  >
                    {splitSaving ? "Saving…" : "Save split"}
                  </Button>
                </div>
              </div>
            </div>
          )}
        </Card>
      )}

      {/* Unsplit confirmation dialog */}
      <Dialog
        open={unsplitConfirmOpen}
        onClose={() => setUnsplitConfirmOpen(false)}
        title="Remove this split?"
        footer={
          <>
            <Button type="button" variant="neutral" size="sm" onClick={() => setUnsplitConfirmOpen(false)}>
              Cancel
            </Button>
            <Button type="button" variant="destructive" size="sm" loading={splitSaving} onClick={handleUnsplit}>
              Remove split
            </Button>
          </>
        }
      >
        <p className="text-sm leading-relaxed">
          The transaction will go back to a single category. This cannot be undone.
        </p>
      </Dialog>

      {/* ── Transfer ───────────────────────────────────────────────────── */}
      {detail.transferPair && (
        <Card bordered className="p-5 sm:p-6">
          <h2 className="text-sm font-bold text-brand-black dark:text-ink-50 mb-1">
            {detail.transferPair.status === "confirmed" ? "Transfer between your accounts" : "Looks like a transfer"}
          </h2>
          <p className="text-sm text-gray-500 dark:text-ink-50/65 mb-2">
            {detail.transferPair.direction === "out" ? "Money moved out of this account" : "Money moved into this account"}
          </p>
          {detail.transferPair.counterpart && (
            <Link
              href={`/app/transactions/${detail.transferPair.counterpart.id}`}
              className="inline-flex items-center gap-1 text-sm font-medium text-brand-green dark:text-mint hover:underline"
            >
              Other leg: {detail.transferPair.counterpart.name}
              {detail.transferPair.counterpart.accountName ? ` · ${detail.transferPair.counterpart.accountName}` : ""}
              {" · "}{formatDateShort(detail.transferPair.counterpart.date)} →
            </Link>
          )}
        </Card>
      )}

      {/* ── Recurring ──────────────────────────────────────────────────── */}
      {detail.recurringStream && (
        <Card bordered className="p-5 sm:p-6">
          <h2 className="text-sm font-bold text-brand-black dark:text-ink-50 mb-1">
            ↻ Recurring {detail.recurringStream.streamType === "inflow" ? "income" : "charge"}
          </h2>
          <p className="text-sm text-gray-500 dark:text-ink-50/65">
            Usually about {fmt(detail.recurringStream.averageAmountCents)}{" "}
            {FREQUENCY_LABELS[detail.recurringStream.frequency] ?? "on a regular schedule"}
          </p>
          {detail.recurringStream.nextDate && (
            <p className="text-xs text-gray-400 dark:text-ink-50/50 mt-1">
              Next expected: {formatDateShort(detail.recurringStream.nextDate)}
            </p>
          )}
          {showRecurringLink && (
            <Link
              href="/app/subscriptions"
              className="inline-flex items-center gap-1 text-sm font-medium text-brand-green dark:text-mint hover:underline mt-2"
            >
              View in Subscriptions →
            </Link>
          )}
        </Card>
      )}

      {/* ── Merchant history ───────────────────────────────────────────── */}
      {detail.merchantHistory && (
        <Card bordered className="overflow-hidden">
          <div className="px-5 sm:px-6 pt-5 sm:pt-6 pb-3">
            <h2 className="text-sm font-bold text-brand-black dark:text-ink-50">
              History with {detail.merchantHistory.merchantLabel}
            </h2>
            <p className="text-xs text-gray-500 dark:text-ink-50/65 mt-1">
              {detail.merchantHistory.count} transactions in the last {detail.merchantHistory.windowMonths} months
              {" · "}{fmt(detail.merchantHistory.spendCents)} total
              {avgMonthlySpendCents !== null && (
                <>
                  {" · "}
                  <span title="Average over months with activity">~{fmt(avgMonthlySpendCents)}/mo</span>
                </>
              )}
            </p>
          </div>
          {showMerchantChart && monthlySeries && (
            <div className="px-5 sm:px-6 pb-4">
              <div className="flex items-end gap-1 h-16">
                {monthlySeries.map((m) => (
                  <div
                    key={m.month}
                    title={`${fmt(m.spendCents)} — ${formatMonthLabel(m.month)}`}
                    className={`flex-1 rounded-t-sm ${m.spendCents > 0 ? "bg-brand-green/70 dark:bg-pine" : "bg-stone-100 dark:bg-ink-750"}`}
                    style={
                      m.spendCents > 0
                        ? { height: `${Math.max(2, Math.round((m.spendCents / maxMonthlySpend) * 100))}%` }
                        : { height: "2px" }
                    }
                  />
                ))}
              </div>
              <div className="flex items-center justify-between mt-1">
                <span className="text-[10px] text-gray-400 dark:text-ink-50/50">{formatMonthLabel(monthlySeries[0]!.month)}</span>
                <span className="text-[10px] text-gray-400 dark:text-ink-50/50">
                  {formatMonthLabel(monthlySeries[monthlySeries.length - 1]!.month)}
                </span>
              </div>
            </div>
          )}
          <div className="divide-y divide-stone-100 dark:divide-white/8">
            {detail.merchantHistory.recent.map((r) => (
              <Link
                key={r.id}
                href={`/app/transactions/${r.id}`}
                className="px-5 sm:px-6 py-2.5 flex items-center justify-between gap-3 hover:bg-stone-50 dark:hover:bg-ink-750 transition-colors"
              >
                <span className="flex items-center gap-2 text-sm text-brand-black dark:text-ink-50">
                  {formatDateShort(r.date)}
                  {r.pending && <span className="text-xs text-amber-600 font-medium">Pending</span>}
                </span>
                <span className={`text-sm font-medium ${r.amountCents < 0 ? "text-brand-green" : "text-brand-black dark:text-ink-50"}`}>
                  {r.amountCents < 0 ? "+" : ""}{fmt(r.amountCents)}
                </span>
              </Link>
            ))}
          </div>
        </Card>
      )}

      {/* ── Receipts ───────────────────────────────────────────────────── */}
      <AttachmentsCard transactionId={detail.id} initial={detail.attachments ?? []} txnAmountCents={detail.amountCents} merchantLabel={name} isPlus={isPlus} categories={categories} />

      {/* ── HSA vault ──────────────────────────────────────────────────── */}
      <HsaClaimCard
        transactionId={detail.id}
        amountCents={detail.amountCents}
        pending={detail.pending}
        isPlus={isPlus}
        attachmentId={detail.attachments?.[0]?.id ?? null}
        initialClaim={hsaClaim}
      />

      {/* ── Note ───────────────────────────────────────────────────────── */}
      <Card bordered className="p-5 sm:p-6">
        <Input
          id="txn-detail-notes"
          label="Note"
          type="text"
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          onBlur={handleNotesSave}
          onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }}
          disabled={saving}
          maxLength={500}
          placeholder="Add a note…"
        />
      </Card>

      {/* ── Actions ────────────────────────────────────────────────────── */}
      <div className="flex flex-wrap gap-3">
        {detail.amountCents > 0 && (
          <Button variant="secondary" size="sm" onClick={handleToggleExcludeFromRate} disabled={saving}>
            {excludedFromRate ? "Count this in my budget again" : "Mark as a one-off (kept out of budget)"}
          </Button>
        )}
        {!hasSplits && !splitMode && (
          <Button variant="ghost" size="sm" onClick={openSplitEditor}>
            Split transaction…
          </Button>
        )}
        {detail.isManual && !detail.owner && (
          <Button variant="secondary" size="sm" onClick={openEditDialog}>
            Edit details
          </Button>
        )}
        {detail.isManual && !detail.owner && (
          <Button variant="destructive" size="sm" onClick={() => setDeleteOpen(true)}>
            Delete transaction
          </Button>
        )}
      </div>

      <Dialog
        open={deleteOpen}
        onClose={() => setDeleteOpen(false)}
        title="Delete this transaction?"
        footer={
          <>
            <Button type="button" variant="neutral" size="sm" onClick={() => setDeleteOpen(false)}>
              Cancel
            </Button>
            <Button type="button" variant="destructive" size="sm" loading={deleting} onClick={handleDelete}>
              Delete transaction
            </Button>
          </>
        }
      >
        <p className="text-sm leading-relaxed">
          &ldquo;{name}&rdquo; will be removed permanently.
        </p>
      </Dialog>

      {/* Manual-transaction edit dialog — is_manual + not household-shared only,
          mirroring the delete gate above. Amount edits are refused server-side
          while a split exists (dbUpdateManualTransactionFields `has_splits`);
          the copy comes back verbatim via updateManualTransaction's error. */}
      <Dialog
        open={editOpen}
        onClose={() => setEditOpen(false)}
        title="Edit transaction details"
        footer={
          <>
            <Button type="button" variant="neutral" size="sm" onClick={() => setEditOpen(false)} disabled={editSaving}>
              Cancel
            </Button>
            <Button type="button" variant="primary" size="sm" loading={editSaving} onClick={handleSaveManualEdit}>
              Save changes
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <Input
            id="edit-txn-name"
            label="Description"
            type="text"
            value={editName}
            onChange={(e) => setEditName(e.target.value)}
            maxLength={200}
            disabled={editSaving}
          />
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label
                htmlFor="edit-txn-date"
                className="block text-xs font-semibold text-gray-500 dark:text-ink-50/65 uppercase tracking-wider mb-1.5"
              >
                Date
              </label>
              <input
                id="edit-txn-date"
                type="date"
                value={editDate}
                onChange={(e) => setEditDate(e.target.value)}
                disabled={editSaving}
                className="w-full px-3 py-2 border border-stone-200 dark:border-white/5 rounded-xl text-sm text-brand-black dark:text-ink-50 dark:bg-ink-750 focus:outline-none focus:ring-2 focus:ring-brand-green disabled:opacity-50"
              />
            </div>
            <div>
              <label
                htmlFor="edit-txn-amount"
                className="block text-xs font-semibold text-gray-500 dark:text-ink-50/65 uppercase tracking-wider mb-1.5"
              >
                Amount
              </label>
              <div className="relative">
                <span className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400 text-sm">$</span>
                <input
                  id="edit-txn-amount"
                  type="text"
                  inputMode="decimal"
                  value={editAmount}
                  onChange={(e) => setEditAmount(e.target.value)}
                  placeholder="0.00"
                  disabled={editSaving}
                  className="w-full pl-7 pr-3 py-2 border border-stone-200 dark:border-white/5 rounded-xl text-sm text-brand-black dark:text-ink-50 dark:bg-ink-750 focus:outline-none focus:ring-2 focus:ring-brand-green disabled:opacity-50"
                />
              </div>
            </div>
          </div>
          <Checkbox
            id="edit-txn-income"
            checked={editIsIncome}
            onChange={(e) => setEditIsIncome(e.target.checked)}
            label="This is income"
            disabled={editSaving}
          />
        </div>
      </Dialog>
    </div>
  );
}
