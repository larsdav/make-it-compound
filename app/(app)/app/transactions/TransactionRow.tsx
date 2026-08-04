"use client";

import { useState, useRef } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { toast } from "sonner";
import {
  updateTransactionCategory,
  updateTransactionNote,
  confirmAiCategoryAsRule,
  splitTransaction,
  unsplitTransaction,
  setTransactionExcludedFromRate,
} from "@/app/(app)/actions";
import type { SplitInput } from "@/app/(app)/actions";
import MerchantAvatar from "@/components/app/MerchantAvatar";
import CategoryOptions from "@/components/app/CategoryOptions";
import MethodBucketChip from "./MethodBucketChip";
import ReceiptPeekDialog from "./ReceiptPeekDialog";
import Input from "@/components/ui/Input";
import Select from "@/components/ui/Select";
import Button from "@/components/ui/Button";
import Dialog from "@/components/ui/Dialog";
import { normalizeMerchant } from "@/lib/merchants/normalize";
import { isPaymentNetwork, isMultiCategoryRetailer } from "@/lib/merchants/variable-spend";
import { recordRecentCategory } from "@/lib/ui/category-sort";
import { logClientError } from "@/lib/log-client";
import { toastActionError } from "@/lib/errors/stale-deployment";

/** Mirrors ATTACHMENT_MAX_BYTES in lib/transactions/attachments.ts. Duplicated
 *  (not imported) so this client bundle never pulls in the server-only
 *  R2/D1 attachments module — same pattern as AttachmentsCard. The server
 *  remains the sole enforcement point; this only avoids a wasted round trip. */
const MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024;

interface Category {
  id: string;
  name: string;
  icon: string | null;
  color: string | null;
}

interface Transaction {
  id: string;
  name: string;
  merchant_name: string | null;
  /** Plaid Enrich's cleaned merchant name. Preferred for display. */
  merchant_name_normalized?: string | null;
  amount_cents: number;
  pending: boolean;
  notes: string | null;
  categories: { name: string; icon: string | null; color: string | null } | null;
  accounts: { name: string; mask: string | null } | null;
  category_id: string | null;
  ai_confidence?: "high" | "medium" | "low" | null;
  merchant_logo_url?: string | null;
  /** User-marked one-off — excluded from the savings rate, health score, and
   *  every budget-method category/envelope/bucket (migration 0067) but still
   *  counted in spending charts and totals. */
  excluded_from_rate?: boolean;
  /** Per-category breakdown when this row has been split. Empty/undefined
   *  when not split. While splits exist the parent's category_id is null. */
  splits?: TransactionSplit[];
}

interface TransactionSplit {
  category_id: string | null;
  category_name: string | null;
  category_icon: string | null;
  category_color: string | null;
  amount_cents: number;
  note: string | null;
}

/** Pick the best name to show. Enrich's clean name > raw Plaid > raw description. */
function displayName(t: Transaction): string {
  return t.merchant_name_normalized || t.merchant_name || t.name;
}

interface Props {
  transaction: Transaction;
  allCategories: Category[];
  isRecurring?: boolean;
  isManual?: boolean;
  isDuplicate?: boolean;
  /** Row appears in a pending (status='suggested') transfer_pair. The
   *  pairing heuristic thinks this is one leg of a transfer between the
   *  user's own accounts. Surfaces a badge nudging them to confirm via
   *  the SuggestedTransfersCard above the list. */
  isSuggestedTransfer?: boolean;
  onDelete?: (id: string) => void;
  /** When present, this row belongs to another household member —
   *  show an attribution avatar chip AND disable inline edits. The
   *  caller (TransactionList) already gates onDelete; this prop
   *  also gates the category dropdown and notes input. */
  owner?: { name: string; avatarUrl: string | null };
  /** Method-aware bucket chip: the bucket/category this row is assigned to
   *  under the viewer's budget method (zero-based category, 50/30/20
   *  bucket, custom bucket). Null = unmapped or method without mappings. */
  methodBucket?: string | null;
  /** Current assignment TARGET id (preselects the chip picker). */
  methodBucketId?: string | null;
  /** Assignable buckets (active only) — non-empty turns the chip into an
   *  inline picker (manual wins over AI). */
  methodBucketOptions?: { id: string; name: string }[];
  /** The resolved mapping-table method; null hides the chip entirely. */
  methodKey?: "zero_based" | "fifty_thirty_twenty" | "custom" | "envelope" | null;
  /** Methodology-neutral method display name (chip tooltip). */
  methodLabel?: string | null;
  /** Ledger-category→bucket links for the resolved method (migration 0098):
   *  category_id → bucket target id. Fuels the chip's "Always put <category>
   *  in <bucket>" offer and the category-change auto-assign toast copy. */
  categoryLinks?: Record<string, string>;
  /** Receipt-attachment count (migration 0137) — drives the 📎 badge next to
   *  the pending/recurring badges. 0/undefined renders nothing. When > 0 the
   *  badge is a button opening the receipt peek dialog (2026-07-16). */
  attachmentCount?: number;
  /** Matched receipt line-item name for the active search (2026-07-16) —
   *  explains why this row is in the results when the txn name doesn't. */
  receiptMatch?: string | null;
}

function fmt(cents: number) {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(cents / 100);
}

export function makeSplitRows(amountCents: number): SplitInput[] {
  // Split the total across two rows that always sum back to the exact
  // amount. Halving with toFixed(2) drops the odd penny on odd-cent totals
  // (e.g. $10.01 → 5.00 + 5.00 = $10.00), which leaves the default split
  // unbalanced and makes the client's "must total" guard reject the save.
  // Give the remainder cent to the first row instead.
  const total = Math.abs(amountCents);
  const first = Math.ceil(total / 2);
  const second = total - first;
  return [
    { category_id: null, amount: (first / 100).toFixed(2), note: "" },
    { category_id: null, amount: (second / 100).toFixed(2), note: "" },
  ];
}

/** Up-to-two-letter initials for the household-member attribution chip's
 *  avatar fallback (first + last word). "Household member" → "HM". Mirrors
 *  the shared `ownerInitials` (mobile); web can't import `@compound/shared`. */
export function ownerInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0]!.slice(0, 2).toUpperCase();
  return (parts[0]![0]! + parts[parts.length - 1]![0]!).toUpperCase();
}

export default function TransactionRow({ transaction: t, allCategories, isRecurring, isDuplicate, isSuggestedTransfer, onDelete, owner, methodBucket, methodBucketId, methodBucketOptions = [], methodKey = null, methodLabel, categoryLinks = {}, attachmentCount = 0, receiptMatch = null }: Props) {
  // Household members may now edit each other's transaction METADATA (category,
  // note, split, one-off) — the server authorizes household-wide. The `owner`
  // chip still shows whose row it is; it no longer locks editing. Only delete
  // stays owner-only, gated separately via `onDelete` (passed by the list only
  // for the caller's own manual rows).
  const readOnly = false;
  const router = useRouter();
  const [expanded, setExpanded] = useState(false);
  const [categoryId, setCategoryId] = useState(t.category_id ?? "");
  const [notes, setNotes] = useState(t.notes ?? "");
  const [saving, setSaving] = useState(false);
  const [excludedFromRate, setExcludedFromRate] = useState(t.excluded_from_rate ?? false);
  const notesRef = useRef<HTMLInputElement>(null);

  // Split state
  const [splitMode, setSplitMode] = useState(false);
  const [splits, setSplits] = useState<SplitInput[]>(() => makeSplitRows(t.amount_cents));
  const [splitSaving, setSplitSaving] = useState(false);
  const [unsplitConfirmOpen, setUnsplitConfirmOpen] = useState(false);

  // Receipt peek (2026-07-16): the 📎 badge opens the read-only preview
  // dialog (fetches the detail endpoint on demand) — no navigation needed.
  const [peekOpen, setPeekOpen] = useState(false);

  // Quick-attach: a receipt uploaded straight from the row's expanded panel
  // (no need to open the full detail page). Same REST route + upload
  // pipeline as AttachmentsCard; this row doesn't track the resulting
  // attachment list, so a successful upload just refreshes the page (which
  // recomputes attachmentCount server-side).
  const [uploadingAttachment, setUploadingAttachment] = useState(false);

  const cat = allCategories.find(c => c.id === categoryId) ?? (t.categories as Category | null);
  const acct = t.accounts as { name: string; mask: string | null } | null;

  // Low-confidence affordance: AI was unsure about this row's category.
  // Surface a subtle prompt so the user can confirm or fix in one tap.
  // Suppressed for rows the user has already touched (saving === true means
  // they just confirmed, and ai_confidence is bumped to 'high' server-side
  // on any manual update so this re-evaluates correctly on refresh).
  const showLowConfidence = !readOnly
    && t.ai_confidence === "low"
    && categoryId !== ""
    && !saving;

  // Medium-confidence AI guesses surface as a "confirm this rule?" pill.
  // One tap promotes the silent AI categorization into an explicit
  // user-confirmed rule that future syncs lock in. Doesn't fire when:
  //   - the user already explicitly set the category (ai_confidence='high')
  //   - the row was rule-matched (also 'high')
  //   - no category is assigned (nothing to confirm)
  const showApprovePill = !readOnly
    && t.ai_confidence === "medium"
    && categoryId !== ""
    && !saving;
  const [pillDismissed, setPillDismissed] = useState(false);

  // Consolidate the "system wants your attention" signals into ONE inline
  // pill so the row's identity (merchant + amount) stays scannable. The
  // specifics — and any action — live in the expanded panel below.
  const attention: { key: string; label: string; title: string }[] = [];
  if (isDuplicate) attention.push({
    key: "dup",
    label: "Possible Duplicate",
    title: "Same merchant and amount within 3 days of another transaction.",
  });
  if (isSuggestedTransfer) attention.push({
    key: "xfer",
    label: "Looks Like a Transfer",
    title: "Looks like one leg of a transfer between your accounts. Confirm or reject it in the Suggested transfers card above so it stops counting as spending.",
  });
  if (showLowConfidence && !pillDismissed) attention.push({
    key: "lowconf",
    label: "Check Category",
    title: "The auto-categorizer wasn't sure — confirm it below or pick a different category.",
  });
  if (showApprovePill && !pillDismissed) attention.push({
    key: "confirm",
    label: "Confirm Category",
    title: "Save this merchant→category mapping so future syncs auto-categorize without asking. Confirm below.",
  });

  async function approveAiRule() {
    setSaving(true);
    let result: Awaited<ReturnType<typeof confirmAiCategoryAsRule>>;
    try {
      result = await confirmAiCategoryAsRule(t.id);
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
    setPillDismissed(true);
    toast.success("Saved as a rule — future matches auto-categorize the same way.");
    router.refresh();
  }

  async function handleCategoryChange(newCatId: string) {
    // Optimistic update — reflect change immediately, revert on error
    const prev = categoryId;
    setCategoryId(newCatId);
    setSaving(true);
    let result: Awaited<ReturnType<typeof updateTransactionCategory>>;
    try {
      result = await updateTransactionCategory(t.id, newCatId || null);
    } catch (e) {
      logClientError("transactions.category_update_failed", e, { module: "transactions.row" });
      setSaving(false);
      setCategoryId(prev); // rollback the optimistic change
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
    // Single-row by default. Offer to propagate to every matching
    // transaction (and create a future-sync rule) via a toast action so
    // the user explicitly opts in. Payment networks (Venmo, Zelle, Cash
    // App, PayPal, Apple Cash) bind to the exact amount — the merchant
    // string alone doesn't distinguish rent from gifts. Everything else
    // (retailers + ordinary merchants) gets one merchant-wide rule.
    if (newCatId) {
      const pickedCat = allCategories.find((c) => c.id === newCatId);
      const merchantLabel = t.merchant_name ?? t.name;
      if (pickedCat) {
        const normalized = normalizeMerchant(t.merchant_name ?? t.name);
        const isWire = isPaymentNetwork(normalized);
        // Everything-stores (Amazon, eBay, …) never get a blanket rule — a
        // single category can't be right for them, so we don't offer
        // "Apply to all" (the learner would refuse it anyway).
        const isEverythingStore = isMultiCategoryRetailer(normalized);
        const amt = (t.amount_cents / 100).toLocaleString("en-US", {
          style: "currency", currency: "USD",
        });
        const actionLabel = isWire
          ? `Apply to other ${amt} ${merchantLabel} charges`
          : `Apply to all ${merchantLabel}`;
        const successMsg = isWire
          ? `Applied to other ${amt} ${merchantLabel} charges`
          : `Applied to all ${merchantLabel} transactions`;
        // Category link (migration 0098): the server also assigned the
        // linked method bucket — say so, so the chip change isn't a surprise.
        const assigned = (result as { methodAssigned?: string } | null)?.methodAssigned;
        toast.success(
          assigned
            ? `${pickedCat.name} set — also assigned to ${assigned}`
            : `${pickedCat.name} set for this transaction`,
          {
          duration: 8000,
          // Everything-stores: no "Apply to all" — a blanket category is the
          // wrong tool. The single-row change stands.
          action: isEverythingStore
            ? undefined
            : {
                label: actionLabel,
                onClick: async () => {
                  try {
                    const r = await updateTransactionCategory(t.id, newCatId, true);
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

  async function handleNotesSave() {
    if (notes === (t.notes ?? "")) return;
    setSaving(true);
    try {
      await updateTransactionNote(t.id, notes);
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
    setExcludedFromRate(next); // optimistic
    setSaving(true);
    let result: Awaited<ReturnType<typeof setTransactionExcludedFromRate>>;
    try {
      result = await setTransactionExcludedFromRate(t.id, next);
    } catch (err) {
      setSaving(false);
      setExcludedFromRate(prev); // rollback
      toastActionError(err, "Couldn't reach the server. Please try again.");
      return;
    }
    setSaving(false);
    if ((result as { error?: string } | null)?.error) {
      setExcludedFromRate(prev); // rollback
      toast.error("Could not update");
      return;
    }
    toast.success(next ? "Marked as a one-off — kept out of your budget and savings rate" : "Counting this in your budget and savings rate again");
    router.refresh();
  }

  function updateSplit(index: number, field: keyof SplitInput, value: string) {
    setSplits(prev => prev.map((s, i) => i === index ? { ...s, [field]: value } : s));
  }

  function addSplitRow() {
    setSplits(prev => [...prev, { category_id: null, amount: "0.00", note: "" }]);
  }

  function removeSplitRow(index: number) {
    setSplits(prev => prev.filter((_, i) => i !== index));
  }

  async function handleSaveSplit() {
    const totalCents = splits.reduce((s, r) => s + Math.round(parseFloat(r.amount || "0") * 100), 0);
    const txnCents = Math.abs(t.amount_cents);
    if (totalCents !== txnCents) {
      toast.error(`Split amounts must total ${fmt(txnCents)}`);
      return;
    }
    setSplitSaving(true);
    let result: Awaited<ReturnType<typeof splitTransaction>>;
    try {
      result = await splitTransaction(t.id, splits.map(s => ({ ...s, category_id: s.category_id || null })));
    } catch (e) {
      logClientError("transactions.split_failed", e, { module: "transactions.row" });
      setSplitSaving(false);
      toastActionError(e, "Couldn't reach the server. Please try again.");
      return;
    }
    setSplitSaving(false);
    if (result?.error) { toast.error(result.error); return; }
    toast.success("Transaction split");
    setSplitMode(false);
    // The server nulls the parent's category on split. Mirror that locally so
    // `isSplit` flips on without waiting for a remount; the refreshed props
    // (t.splits) drive the breakdown.
    setCategoryId("");
    router.refresh();
  }

  async function handleUnsplit() {
    setUnsplitConfirmOpen(false);
    setSplitSaving(true);
    let result: Awaited<ReturnType<typeof unsplitTransaction>>;
    try {
      result = await unsplitTransaction(t.id);
    } catch (e) {
      logClientError("transactions.unsplit_failed", e, { module: "transactions.row" });
      setSplitSaving(false);
      toastActionError(e, "Couldn't reach the server. Please try again.");
      return;
    }
    setSplitSaving(false);
    if (result?.error) { toast.error(result.error); return; }
    toast.success("Split removed");
    setSplitMode(false);
    router.refresh();
  }

  async function handleQuickAttach(file: File) {
    if (file.size > MAX_ATTACHMENT_BYTES) {
      toast.error("File is too large (5 MB max).");
      return;
    }
    setUploadingAttachment(true);
    try {
      const fd = new FormData();
      fd.append("file", file);
      const res = await fetch(`/api/transactions/${t.id}/attachments`, { method: "POST", body: fd });
      const body = (await res.json().catch(() => null)) as
        | { error?: string; attachments?: { extraction?: { status?: string } }[] }
        | null;
      if (!res.ok) {
        toast.error(body?.error ?? "Couldn't upload the receipt. Please try again.");
        return;
      }
      // A `pending` extraction on the fresh row means the AI scan actually
      // started (Plus). Base tier stores the file only — say so truthfully.
      const scanning = body?.attachments?.some((a) => a.extraction?.status === "pending") ?? false;
      toast.success(scanning ? "Receipt attached — scan starts automatically" : "Receipt attached");
      router.refresh();
    } catch (e) {
      logClientError("transactions.quick_attach_failed", e, { module: "transactions.row" });
      toast.error("Couldn't reach the server. Please try again.");
    } finally {
      setUploadingAttachment(false);
    }
  }

  const splitTotal = splits.reduce((s, r) => s + Math.round(parseFloat(r.amount || "0") * 100), 0);
  const txnCents = Math.abs(t.amount_cents);
  const splitDiff = splitTotal - txnCents;

  // A row is "split" when it has saved split rows AND no own category
  // (the split nulls the parent's category_id). The breakdown drives both
  // the collapsed badge and the expanded summary.
  const savedSplits = t.splits ?? [];
  const isSplit = savedSplits.length > 0 && !categoryId;

  return (
    <div className={`transition-colors ${expanded ? "bg-stone-50 dark:bg-ink-750" : "hover:bg-stone-50 dark:hover:bg-ink-750"}`}>
      {/* Main row — a <div role="button"> rather than a real <button>
          because we conditionally render the "✓ Make this a rule" button
          inside it (and previously, nested <button> inside <button> is
          invalid HTML, which made Chromium's parser auto-close the outer
          button and reparent the rest of the row up to body level —
          orphan TransactionRow markup escaping <main> on /app/transactions
          and any page that streamed rows in via prefetch). */}
      <div
        role="button"
        tabIndex={0}
        aria-expanded={expanded}
        onClick={() => setExpanded(v => !v)}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            setExpanded(v => !v);
          }
        }}
        className="w-full flex items-center gap-4 px-5 py-3.5 text-left cursor-pointer"
      >
        <MerchantAvatar
          logoUrl={t.merchant_logo_url ?? null}
          icon={cat?.icon ?? "💳"}
          color={cat?.color ?? null}
        />

        <div className="flex-1 min-w-0">
          <p className="text-sm font-medium text-brand-black dark:text-ink-50 truncate">
            {displayName(t)}
          </p>
          <div className="flex flex-wrap items-center gap-1.5 mt-0.5">
            {cat && !isSplit && (
              <span
                className="text-xs font-medium px-1.5 py-0.5 rounded-md"
                style={{ backgroundColor: cat.color ? `${cat.color}18` : undefined, color: cat.color ?? undefined }}
              >
                {cat.name}
              </span>
            )}
            {isSplit && (
              <span
                className="text-xs font-medium px-1.5 py-0.5 rounded-md bg-stone-100 dark:bg-ink-750 text-gray-600 dark:text-ink-50/80"
                title={savedSplits
                  .map((s) => `${s.category_name ?? "Uncategorized"}: ${fmt(Math.abs(s.amount_cents))}`)
                  .join(" · ")}
              >
                ⇄ Split · {savedSplits.length} categories
              </span>
            )}
            {acct && (
              <span className="text-xs text-gray-500 dark:text-ink-50/65">
                {acct.name}{acct.mask ? ` ····${acct.mask}` : ""}
              </span>
            )}
            {t.pending && <span className="text-xs text-amber-600 font-medium">Pending</span>}
            {isRecurring && <span className="text-xs text-blue-500 font-medium">↻ Recurring</span>}
            {attachmentCount > 0 && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setPeekOpen(true);
                }}
                title="View receipt"
                aria-label={`View ${attachmentCount > 1 ? `${attachmentCount} receipts` : "receipt"} for ${displayName(t)}`}
                className="text-xs font-medium px-1.5 py-0.5 rounded-md bg-stone-100 dark:bg-ink-750 text-gray-600 dark:text-ink-50/80 hover:bg-stone-200 dark:hover:bg-ink-700 transition-colors cursor-pointer"
              >
                📎{attachmentCount > 1 ? ` ${attachmentCount}` : ""}
              </button>
            )}
            {receiptMatch && (
              <span
                className="text-xs px-1.5 py-0.5 rounded-md bg-stone-100 dark:bg-ink-750 text-gray-500 dark:text-ink-50/65 truncate max-w-[16rem]"
                title={`Matched a receipt item: ${receiptMatch}`}
              >
                Receipt: {receiptMatch}
              </span>
            )}
            {methodKey && (methodBucket || methodBucketOptions.length > 0) && (
              <MethodBucketChip
                transactionId={t.id}
                method={methodKey}
                methodLabel={methodLabel ?? null}
                options={methodBucketOptions}
                currentId={methodBucketId ?? null}
                currentName={methodBucket ?? null}
                readOnly={readOnly}
                categoryId={categoryId || null}
                categoryName={cat?.name ?? null}
                linkedTargetId={categoryId ? categoryLinks[categoryId] ?? null : null}
                merchant={displayName(t)}
              />
            )}
            {owner && (
              <span
                className="inline-flex items-center gap-1 text-xs font-medium pl-0.5 pr-1.5 py-0.5 rounded-full bg-stone-100 dark:bg-ink-750 text-gray-600 dark:text-ink-50/80"
                title={`Shared from ${owner.name} — read-only for you`}
              >
                {owner.avatarUrl ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={owner.avatarUrl}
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
                    {ownerInitials(owner.name)}
                  </span>
                )}
                <span>{owner.name}</span>
              </span>
            )}
            {/* One consolidated "needs review" pill instead of up to four
                separate flags. Tapping the row expands it where each item —
                and its action — is laid out in full. */}
            {attention.length === 1 && (
              <span
                className="text-xs text-amber-700 dark:text-amber-400 font-medium bg-amber-50 dark:bg-amber-950/30 px-1.5 py-0.5 rounded-md"
                title={attention[0]!.title}
              >
                ⚠ {attention[0]!.label}
              </span>
            )}
            {attention.length > 1 && (
              <span
                className="text-xs text-amber-700 dark:text-amber-400 font-medium bg-amber-50 dark:bg-amber-950/30 px-1.5 py-0.5 rounded-md"
                title={attention.map((a) => a.label).join(" · ")}
              >
                ⚠ {attention.length} to review
              </span>
            )}
            {excludedFromRate && (
              <span
                className="text-xs text-violet-700 dark:text-violet-300 font-medium bg-violet-50 dark:bg-violet-950/30 px-1.5 py-0.5 rounded-md"
                title="Marked as a one-off — left out of your budget categories, savings rate, and budget-health score so a rare expense doesn't drag them down. Still shows in your spending charts."
              >
                ⊘ One-off
              </span>
            )}
            {t.notes && <span className="text-xs text-gray-500 dark:text-ink-50/65 italic truncate max-w-32">{t.notes}</span>}
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <p className={`text-sm font-semibold ${t.amount_cents < 0 ? "text-brand-green" : "text-brand-black dark:text-ink-50"}`}>
            {t.amount_cents < 0 ? "+" : ""}{fmt(Math.abs(t.amount_cents))}
          </p>
          <svg
            className={`w-4 h-4 text-gray-300 dark:text-ink-50/40 transition-transform ${expanded ? "rotate-180" : ""}`}
            fill="none" stroke="currentColor" viewBox="0 0 24 24"
          >
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
          </svg>
        </div>
      </div>

      {/* Expanded edit panel */}
      {expanded && (
        <div className="px-5 pb-4 border-t border-stone-100 dark:border-white/5 pt-3 space-y-3">
          {/* Attention details — the full text behind the consolidated
              "needs review" pill, plus the one-tap rule action when the
              AI made a medium-confidence guess. */}
          {attention.length > 0 && (
            <div className="rounded-xl bg-amber-50 dark:bg-amber-950/20 border border-amber-100 dark:border-amber-900/40 px-3.5 py-3 space-y-2">
              <ul className="space-y-1">
                {attention.map((a) => (
                  <li key={a.key} className="text-xs text-amber-900 dark:text-amber-200 leading-relaxed">
                    <span className="font-semibold">{a.label}.</span> {a.title}
                  </li>
                ))}
              </ul>
              {(showApprovePill || showLowConfidence) && !pillDismissed && (
                <button
                  type="button"
                  onClick={(e) => { e.stopPropagation(); approveAiRule(); }}
                  disabled={saving}
                  aria-busy={saving}
                  className="text-xs text-brand-green dark:text-brand-gold-light font-semibold bg-brand-green-light dark:bg-emerald-950/30 hover:bg-emerald-100 dark:hover:bg-emerald-900/40 px-2.5 py-1 rounded-md transition-colors disabled:opacity-50"
                >
                  {showLowConfidence ? "✓ Confirm category" : "✓ Make this a rule"}
                </button>
              )}
            </div>
          )}
          {/* Split breakdown — shown in place of the single-category control
              when this row is split. Read-only summary; use "Edit split" /
              "Remove split" below to change it. */}
          {isSplit && !splitMode && (
            <div className="rounded-xl border border-stone-200 dark:border-white/5 bg-white dark:bg-ink-800 divide-y divide-stone-100 dark:divide-white/8">
              <div className="px-3.5 py-2 flex items-center justify-between">
                <span className="text-xs font-semibold text-gray-500 dark:text-ink-50/65 uppercase tracking-wider">
                  Split into {savedSplits.length}
                </span>
                <span className="text-xs text-gray-500 dark:text-ink-50/65">{fmt(txnCents)}</span>
              </div>
              {savedSplits.map((s, i) => (
                <div key={i} className="px-3.5 py-2 flex items-center justify-between gap-3">
                  <span className="flex items-center gap-1.5 min-w-0">
                    <span
                      className="text-xs font-medium px-1.5 py-0.5 rounded-md shrink-0"
                      style={{ backgroundColor: s.category_color ? `${s.category_color}18` : undefined, color: s.category_color ?? undefined }}
                    >
                      {s.category_icon ? `${s.category_icon} ` : ""}{s.category_name ?? "Uncategorized"}
                    </span>
                    {s.note && <span className="text-xs text-gray-400 dark:text-ink-50/50 italic truncate">{s.note}</span>}
                  </span>
                  <span className="text-sm font-medium text-brand-black dark:text-ink-50 shrink-0">{fmt(Math.abs(s.amount_cents))}</span>
                </div>
              ))}
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {/* Category — hidden while split; the breakdown above replaces it. */}
            {!isSplit && (
            <Select
              id={`txn-${t.id}-category`}
              label="Category"
              value={categoryId}
              onChange={e => handleCategoryChange(e.target.value)}
              disabled={saving || readOnly}
            >
              <option value="">Uncategorized</option>
              {/* Archived categories are excluded from the offered list but
                  historical rows still point at them — pin the current one
                  so the select doesn't silently display "Uncategorized". */}
              {categoryId !== "" && !allCategories.some(c => c.id === categoryId) && cat && (
                <option value={categoryId}>{cat.icon ? `${cat.icon} ` : ""}{cat.name} (archived)</option>
              )}
              <CategoryOptions categories={allCategories} />
            </Select>
            )}

            {/* Notes */}
            <Input
              id={`txn-${t.id}-notes`}
              ref={notesRef}
              label="Notes"
              type="text"
              value={notes}
              onChange={e => setNotes(e.target.value)}
              onBlur={handleNotesSave}
              onKeyDown={e => { if (e.key === "Enter") { e.currentTarget.blur(); } }}
              disabled={saving || readOnly}
              placeholder="Add a note…"
            />
          </div>
          {saving && <p className="text-xs text-gray-500 dark:text-ink-50/65">Saving…</p>}

          {/* Split transaction */}
          {!splitMode ? (
            <div className="space-y-2 pt-1">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-3">
                {!readOnly && (
                  <button
                    type="button"
                    onClick={() => {
                      // Pre-fill the editor with existing splits when re-editing,
                      // otherwise seed a balanced two-row default.
                      setSplits(
                        isSplit
                          ? savedSplits.map((s) => ({
                              category_id: s.category_id,
                              amount: (Math.abs(s.amount_cents) / 100).toFixed(2),
                              note: s.note ?? "",
                            }))
                          : makeSplitRows(t.amount_cents),
                      );
                      setSplitMode(true);
                    }}
                    className="flex items-center gap-1.5 text-xs text-gray-500 dark:text-ink-50/65 hover:text-brand-green transition-colors"
                  >
                    <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 7h12m0 0l-4-4m4 4l-4 4m0 6H4m0 0l4 4m-4-4l4-4" />
                    </svg>
                    {isSplit ? "Edit split" : "Split transaction"}
                  </button>
                )}
                {!readOnly && isSplit && (
                  <button
                    type="button"
                    onClick={() => setUnsplitConfirmOpen(true)}
                    disabled={splitSaving}
                    className="flex items-center gap-1.5 text-xs text-gray-500 dark:text-ink-50/65 hover:text-rose-500 transition-colors disabled:opacity-50"
                  >
                    {splitSaving ? "Removing…" : "Remove split"}
                  </button>
                )}
                {/* One-off toggle — only for expense rows (excluding income from
                    the rate would hurt it). Hidden for read-only shared rows. */}
                {!readOnly && t.amount_cents > 0 && (
                  <button
                    type="button"
                    onClick={handleToggleExcludeFromRate}
                    disabled={saving}
                    className="flex items-center gap-1.5 text-xs text-gray-500 dark:text-ink-50/65 hover:text-violet-600 dark:hover:text-violet-400 transition-colors disabled:opacity-50"
                  >
                    <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M18.364 5.636A9 9 0 105.636 18.364 9 9 0 0018.364 5.636zM5.636 5.636l12.728 12.728" />
                    </svg>
                    {excludedFromRate ? "Count this in my budget again" : "Mark as a one-off"}
                  </button>
                )}
                {!readOnly && (
                  <label
                    onClick={(e) => e.stopPropagation()}
                    title="Attach a receipt or document — on Compound Plus it's read automatically (merchant, total, line items) to suggest a category or split"
                    className={`flex items-center gap-1.5 text-xs transition-colors ${
                      uploadingAttachment
                        ? "text-gray-400 dark:text-ink-50/40 cursor-not-allowed"
                        : "text-gray-500 dark:text-ink-50/65 hover:text-brand-green dark:hover:text-mint cursor-pointer"
                    }`}
                  >
                    {uploadingAttachment ? "Uploading…" : "📎 Attach receipt"}
                    <input
                      type="file"
                      accept="image/jpeg,image/png,image/webp,application/pdf"
                      className="hidden"
                      disabled={uploadingAttachment}
                      aria-label="Attach a receipt"
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        e.target.value = "";
                        if (file) void handleQuickAttach(file);
                      }}
                    />
                  </label>
                )}
                <Link
                  href={`/app/transactions/${t.id}`}
                  onClick={(e) => e.stopPropagation()}
                  className="text-xs text-brand-green dark:text-mint hover:underline"
                >
                  View full details →
                </Link>
              </div>
              {onDelete && (
                <button
                  type="button"
                  onClick={() => onDelete(t.id)}
                  className="text-xs text-gray-500 dark:text-ink-50/65 hover:text-rose-500 transition-colors"
                >
                  Delete transaction
                </button>
              )}
            </div>
            {/* Plain-language explainer for the one-off control — the term
                "savings rate" alone left users unsure what it does. */}
            {!readOnly && t.amount_cents > 0 && (
              <p className="text-[11px] leading-relaxed text-gray-400 dark:text-ink-50/50">
                A <span className="font-medium text-gray-500 dark:text-ink-50/65">one-off</span>{" "}is an unusual expense — a car repair, a medical bill, a flight — that isn&apos;t part of your normal monthly spending. Marking it keeps it out of your budget categories, savings rate, and budget-health score so one rare expense doesn&apos;t make a good month look bad. It still shows in your spending charts.
              </p>
            )}
            </div>
          ) : (
            <div className="pt-2 border-t border-stone-100 dark:border-white/5 space-y-2">
              <div className="flex items-center justify-between mb-1">
                <p className="text-xs font-semibold text-gray-500 dark:text-ink-50/65 uppercase tracking-wider">Split {fmt(txnCents)}</p>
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
                      onChange={e => { updateSplit(i, "category_id", e.target.value); if (e.target.value) recordRecentCategory(e.target.value); }}
                      className="flex-1 min-w-0 px-2 py-2 border border-stone-200 dark:border-white/5 rounded-lg text-xs bg-white dark:bg-ink-750 text-brand-black dark:text-ink-50 focus:outline-none focus:ring-1 focus:ring-brand-green"
                    >
                      <option value="">Uncategorized</option>
                      <CategoryOptions categories={allCategories} />
                    </select>
                    <div className="relative w-24 shrink-0">
                      <span className="absolute left-2 top-1/2 -translate-y-1/2 text-gray-400 text-xs">$</span>
                      <input
                        type="text" inputMode="decimal"
                        value={s.amount}
                        onChange={e => updateSplit(i, "amount", e.target.value)}
                        className="w-full pl-5 pr-2 py-2 border border-stone-200 dark:border-white/5 rounded-lg text-xs text-right text-brand-black dark:text-ink-50 dark:bg-ink-750 focus:outline-none focus:ring-1 focus:ring-brand-green"
                      />
                    </div>
                  </div>
                  <div className="flex gap-2 sm:contents">
                    <input
                      type="text"
                      value={s.note}
                      onChange={e => updateSplit(i, "note", e.target.value)}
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
        </div>
      )}

      {/* Unsplit confirmation dialog */}
      <Dialog
        open={unsplitConfirmOpen}
        onClose={() => setUnsplitConfirmOpen(false)}
        title="Remove this split?"
        footer={
          <>
            <Button
              type="button"
              variant="neutral"
              size="sm"
              onClick={() => setUnsplitConfirmOpen(false)}
            >
              Cancel
            </Button>
            <Button
              type="button"
              variant="destructive"
              size="sm"
              onClick={handleUnsplit}
            >
              Remove split
            </Button>
          </>
        }
      >
        <p className="text-sm text-sage leading-relaxed">
          The transaction will go back to a single category. This cannot be undone.
        </p>
      </Dialog>

      {/* Receipt peek — mounted only after the first badge click so the
          list never pays the dialog cost for rows nobody peeks at. */}
      {peekOpen && (
        <ReceiptPeekDialog
          open={peekOpen}
          onClose={() => setPeekOpen(false)}
          transactionId={t.id}
          merchantLabel={displayName(t)}
        />
      )}
    </div>
  );
}
