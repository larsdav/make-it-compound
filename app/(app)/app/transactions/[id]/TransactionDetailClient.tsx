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
} from "@/app/(app)/actions";
import MerchantAvatar from "@/components/app/MerchantAvatar";
import CategoryOptions from "@/components/app/CategoryOptions";
import MethodBucketChip, { type MappingMethod } from "../MethodBucketChip";
import Card from "@/components/ui/Card";
import Button from "@/components/ui/Button";
import Select from "@/components/ui/Select";
import Input from "@/components/ui/Input";
import Dialog from "@/components/ui/Dialog";
import { normalizeMerchant } from "@/lib/merchants/normalize";
import { isPaymentNetwork, isMultiCategoryRetailer } from "@/lib/merchants/variable-spend";
import { recordRecentCategory } from "@/lib/ui/category-sort";
import { logClientError } from "@/lib/log-client";
import type { CategoryLite } from "@/lib/categories-cache";
import type { TransactionDetailResponse } from "@/schemas/api/responses";

export interface MethodProps {
  method:       MappingMethod;
  methodLabel:  string | null;
  options:      { id: string; name: string }[];
  currentId:    string | null;
  currentName:  string | null;
  /** Ledger category id → method bucket target id (migration 0098). */
  categoryLinks: Record<string, string>;
}

interface Props {
  detail:      TransactionDetailResponse;
  /** Active-only picker list (OFFERING contract) — the current category's
   *  display fields already come resolved on `detail.category`. */
  categories:  CategoryLite[];
  methodProps: MethodProps | null;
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

export default function TransactionDetailClient({ detail, categories, methodProps }: Props) {
  const router = useRouter();
  const [categoryId, setCategoryId] = useState(detail.categoryId ?? "");
  const [notes, setNotes] = useState(detail.notes ?? "");
  const [excludedFromRate, setExcludedFromRate] = useState(detail.excludedFromRate ?? false);
  const [saving, setSaving] = useState(false);
  const [ruleApproved, setRuleApproved] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const name = displayName(detail);
  const hasSplits = (detail.splits?.length ?? 0) > 0;
  const foundCategory = categories.find((c) => c.id === categoryId) ?? null;
  const cat: CatLike | null = foundCategory ?? detail.category ?? null;
  const isTransfer = detail.transferPair?.status === "confirmed";
  const txnType = isTransfer ? "Transfer" : detail.amountCents > 0 ? "Expense" : "Income";
  const showRecurringBadge = detail.isRecurring && !detail.recurringStream;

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
      toast.error("Couldn't reach the server. Please try again.");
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
                    } catch {
                      toast.error("Couldn't reach the server. Please try again.");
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
    } catch {
      setSaving(false);
      toast.error("Couldn't reach the server. Please try again.");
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
    } catch {
      setSaving(false);
      toast.error("Couldn't save the note. Please try again.");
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
    } catch {
      setSaving(false);
      setExcludedFromRate(prev);
      toast.error("Couldn't reach the server. Please try again.");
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
    } catch {
      setDeleting(false);
      toast.error("Couldn't reach the server. Please try again.");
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

        {/* Raw bank descriptor, when it differs from the cleaned display name. */}
        {detail.name !== name && (
          <p className="text-xs text-gray-400 dark:text-ink-50/50 italic mt-1">
            Appears on your bank statement as &ldquo;{detail.name}&rdquo;
          </p>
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
      {hasSplits && (
        <Card bordered className="overflow-hidden">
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
          <p className="px-5 sm:px-6 py-3 text-xs text-gray-400 dark:text-ink-50/50 border-t border-stone-100 dark:border-white/8">
            Edit the split from the transactions list.
          </p>
        </Card>
      )}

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
            </p>
          </div>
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
    </div>
  );
}
