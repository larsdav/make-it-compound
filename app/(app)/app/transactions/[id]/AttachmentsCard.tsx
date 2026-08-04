"use client";

/**
 * "Receipts" card on the transaction detail page (migration 0137,
 * 2026-07-15) — attach up to 3 receipt/photo/PDF files (5 MB each) to a
 * transaction. Household members may attach to each other's rows (budget
 * metadata, same rule as notes/category); the server enforces the rest
 * (delete of someone else's upload can 403 — that error surfaces verbatim).
 *
 * Uploads/deletes call the REST routes directly (no Server-Action twin —
 * uploads don't fit; see specs/mobile-and-api.md):
 *   POST   /api/transactions/[id]/attachments  (multipart `file`)
 *   GET    /api/attachments/[attachmentId]     (streams bytes, same-origin
 *                                                cookies carry auth)
 *   DELETE /api/attachments/[attachmentId]
 *   POST   /api/attachments/[attachmentId]/extract  (re-run the vision pass)
 *   PATCH  /api/attachments/[attachmentId]/item-category  (correct one line
 *                                                item's category tag)
 *
 * Receipt intelligence (migration 0138): each attachment may carry an
 * `extraction` object — status + merchant/date/total/line-items plus
 * read-time-derived suggestions (suggestedCategory OR suggestedSplit).
 * SUGGESTIONS ONLY — nothing is ever auto-applied; every write happens on an
 * explicit button tap (splitTransaction / updateTransactionCategory, the
 * same Server Actions the rest of the detail page uses).
 *
 * This component owns its own local list (seeded from the server-rendered
 * `initial` prop) — every mutation's response already carries the
 * authoritative state. A pending extraction additionally schedules
 * router.refresh() (~6s / ~14s) so the server-computed suggestions arrive
 * without user action; the local list re-adopts `initial` only when its
 * CONTENT changes (a fresh server render), so a parent re-render can't
 * clobber a just-uploaded attachment.
 */

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import Card from "@/components/ui/Card";
import Button from "@/components/ui/Button";
import Dialog from "@/components/ui/Dialog";
import { splitTransaction, updateTransactionCategory } from "@/app/(app)/actions";
import CategoryOptions from "@/components/app/CategoryOptions";
import { logClientError } from "@/lib/log-client";
import type { CategoryLite } from "@/lib/categories-cache";
import type { TransactionDetailResponse } from "@/schemas/api/responses";
import { toastActionError } from "@/lib/errors/stale-deployment";

type AttachmentItem = NonNullable<TransactionDetailResponse["attachments"]>[number];
type Extraction = NonNullable<AttachmentItem["extraction"]>;
type SuggestedSplitRow = NonNullable<Extraction["suggestedSplit"]>[number];

/** Mirrors ATTACHMENT_MAX_BYTES / ATTACHMENT_MAX_PER_TXN in
 *  lib/transactions/attachments.ts. Duplicated (not imported) so this client
 *  bundle never pulls in that module's server-only R2/D1 imports — the
 *  server remains the sole enforcement point; these only drive the client
 *  hint + an early bail before a wasted upload round trip. */
const MAX_BYTES = 5 * 1024 * 1024;
const MAX_PER_TXN = 3;

/** Items lists longer than this start collapsed behind a "Show N items" toggle. */
const ITEMS_COLLAPSE_THRESHOLD = 6;

interface Props {
  transactionId: string;
  initial: AttachmentItem[];
  /** Signed charge amount (transactions.amount_cents) — the receipt-total
   *  mismatch note shows it so the comparison is concrete. */
  txnAmountCents: number;
  /** The page's resolved display name for this transaction — used for the
   *  insights region's accessible label. */
  merchantLabel: string;
  /** Viewer's plan tier (server-resolved). Capture is free on every tier;
   *  AI extraction — and therefore the scan button and the "what this does"
   *  copy — is Plus-only (2026-07-15). */
  isPlus: boolean;
  /** Household picker categories — the options each item chip's select
   *  offers when correcting the model's per-item tag (2026-07-16). */
  categories: CategoryLite[];
}

function fmt(cents: number): string {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(Math.abs(cents) / 100);
}

function Spinner({ className }: { className: string }) {
  return (
    <svg className={className} fill="none" viewBox="0 0 24 24" aria-hidden="true">
      <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
      <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8H4z" />
    </svg>
  );
}

export default function AttachmentsCard({ transactionId, initial, txnAmountCents, merchantLabel, isPlus, categories }: Props) {
  const router = useRouter();
  const [attachments, setAttachments] = useState<AttachmentItem[]>(initial);
  const [uploading, setUploading] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [lightboxId, setLightboxId] = useState<string | null>(null);
  const [scanningId, setScanningId] = useState<string | null>(null);
  const [applyingSplitId, setApplyingSplitId] = useState<string | null>(null);
  const [settingCategoryId, setSettingCategoryId] = useState<string | null>(null);
  const [expandedItems, setExpandedItems] = useState<Record<string, boolean>>({});
  const [editingItemKey, setEditingItemKey] = useState<string | null>(null);

  const confirmDeleteAttachment = attachments.find((a) => a.id === confirmDeleteId) ?? null;
  const lightboxAttachment = attachments.find((a) => a.id === lightboxId) ?? null;

  // Re-adopt the server list only when its CONTENT changes (router.refresh()
  // delivered fresh data — e.g. a pending extraction completed). Keyed on the
  // serialized content, not the array identity: `detail.attachments ?? []`
  // re-evaluates on every parent render, and adopting blindly would clobber a
  // locally-merged upload/scan result with stale server state.
  const serverKey = JSON.stringify(initial);
  const lastServerKeyRef = useRef(serverKey);
  useEffect(() => {
    if (serverKey !== lastServerKeyRef.current) {
      lastServerKeyRef.current = serverKey;
      setAttachments(initial);
    }
  }, [serverKey, initial]);

  // While any extraction is pending, pull the server-computed result in
  // without user action. The window must cover the WORST-case ladder — up
  // to 4 model attempts across two candidates can run ~45s (the 2026-07-15
  // "spinner stuck on Reading receipt" report: the result landed after the
  // old 6s/14s polls had already stopped).
  const hasPending = attachments.some((a) => a.extraction?.status === "pending");
  useEffect(() => {
    if (!hasPending) return;
    const t1 = setTimeout(() => router.refresh(), 6_000);
    const t2 = setTimeout(() => router.refresh(), 14_000);
    const t3 = setTimeout(() => router.refresh(), 28_000);
    const t4 = setTimeout(() => router.refresh(), 50_000);
    const t5 = setTimeout(() => router.refresh(), 80_000);
    const t6 = setTimeout(() => router.refresh(), 115_000);
    return () => {
      for (const t of [t1, t2, t3, t4, t5, t6]) clearTimeout(t);
    };
  }, [hasPending, router]);

  // Staged copy while pending — the extraction is genuinely multi-step
  // (text layer → page render → vision), so advancing the label with
  // elapsed time is honest AND reads as progress instead of a stall. The
  // clock is client-side (from when this component first saw the pending
  // row), which is close enough: the queue picks work up within seconds.
  const [pendingElapsed, setPendingElapsed] = useState(0);
  // Reset during render (not in the effect below) when a pending run just
  // ended, so a fresh run always starts its label at "Reading receipt…"
  // instead of the previous run's stale elapsed value.
  const [prevHasPending, setPrevHasPending] = useState(hasPending);
  if (hasPending !== prevHasPending) {
    setPrevHasPending(hasPending);
    if (!hasPending) setPendingElapsed(0);
  }
  useEffect(() => {
    if (!hasPending) return;
    const started = Date.now();
    const tick = setInterval(() => setPendingElapsed(Date.now() - started), 3_000);
    return () => clearInterval(tick);
  }, [hasPending]);
  const pendingLabel =
    pendingElapsed < 10_000 ? "Reading receipt…"
    : pendingElapsed < 35_000 ? "Pulling out the merchant, total, and items…"
    : pendingElapsed < 65_000 ? "Taking a closer look at the numbers…"
    : "Almost done — double-checking the math…";

  async function handleFile(file: File) {
    if (file.size > MAX_BYTES) {
      toast.error("File is too large (5 MB max).");
      return;
    }
    setUploading(true);
    try {
      const fd = new FormData();
      fd.append("file", file);
      const res = await fetch(`/api/transactions/${transactionId}/attachments`, {
        method: "POST",
        body: fd,
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { error?: string; code?: string } | null;
        toast.error(body?.error ?? "Couldn't upload the receipt. Please try again.");
        return;
      }
      const json = (await res.json()) as { ok: true; attachments: AttachmentItem[] };
      setAttachments(json.attachments);
      toast.success("Receipt added");
    } catch (e) {
      logClientError("transactions.attachment_upload_failed", e, { module: "transactions.detail" });
      toast.error("Couldn't reach the server. Please try again.");
    } finally {
      setUploading(false);
    }
  }

  async function handleConfirmDelete() {
    const id = confirmDeleteId;
    if (!id) return;
    setDeletingId(id);
    try {
      const res = await fetch(`/api/attachments/${id}`, { method: "DELETE" });
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { error?: string } | null;
        toast.error(body?.error ?? "Couldn't remove the receipt. Please try again.");
        return;
      }
      setAttachments((prev) => prev.filter((a) => a.id !== id));
      toast.success("Receipt removed");
      setConfirmDeleteId(null);
    } catch (e) {
      logClientError("transactions.attachment_delete_failed", e, { module: "transactions.detail" });
      toast.error("Couldn't reach the server. Please try again.");
    } finally {
      setDeletingId(null);
    }
  }

  /** Re-run the vision pass for one attachment (failed rows + pre-0138
   *  uploads with no extraction at all). Runs inline server-side — expect
   *  ~5–15s; the returned attachment carries the fresh extraction. */
  async function handleScan(id: string) {
    setScanningId(id);
    try {
      const res = await fetch(`/api/attachments/${id}/extract`, { method: "POST" });
      const body = (await res.json().catch(() => null)) as
        | { ok?: boolean; attachment?: AttachmentItem; error?: string }
        | null;
      if (!res.ok || !body?.attachment) {
        toast.error(body?.error ?? "Couldn't scan the receipt. Please try again.");
        return;
      }
      const updated = body.attachment;
      setAttachments((prev) => prev.map((a) => (a.id === updated.id ? updated : a)));
    } catch (e) {
      logClientError("transactions.attachment_scan_failed", e, { module: "transactions.detail" });
      toast.error("Couldn't reach the server. Please try again.");
    } finally {
      setScanningId(null);
    }
  }

  /** Apply the receipt's suggested split via the same Server Action the
   *  page's split editor uses. Rows sum exactly to |amountCents| by the
   *  server's contract, so the action's balance check passes. */
  async function handleApplySplit(attachmentId: string, rows: SuggestedSplitRow[]) {
    setApplyingSplitId(attachmentId);
    let result: Awaited<ReturnType<typeof splitTransaction>>;
    try {
      result = await splitTransaction(
        transactionId,
        rows.map((r) => ({
          category_id: r.categoryId,
          amount: (Math.abs(r.amountCents) / 100).toFixed(2),
          note: "",
        })),
      );
    } catch (e) {
      logClientError("transactions.receipt_split_apply_failed", e, { module: "transactions.detail" });
      setApplyingSplitId(null);
      toastActionError(e, "Couldn't reach the server. Please try again.");
      return;
    }
    setApplyingSplitId(null);
    if (result?.error) {
      toast.error(result.error);
      return;
    }
    toast.success("Split applied from receipt");
    router.refresh();
  }

  /** Correct one line item's category tag (2026-07-16). Writes the choice
   *  back into the stored extraction; the response carries the refreshed
   *  attachment, so the suggestion bundle recomputes live from the corrected
   *  tags. Touches only receipt metadata — never the transaction itself. */
  async function handleItemCategory(attachmentId: string, index: number, categoryId: string | null) {
    const key = `${attachmentId}:${index}`;
    setEditingItemKey(key);
    try {
      const res = await fetch(`/api/attachments/${attachmentId}/item-category`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ index, categoryId }),
      });
      const body = (await res.json().catch(() => null)) as
        | { ok?: boolean; attachment?: AttachmentItem; error?: string }
        | null;
      if (!res.ok || !body?.attachment) {
        toast.error(body?.error ?? "Couldn't update the item. Please try again.");
        return;
      }
      const updated = body.attachment;
      setAttachments((prev) => prev.map((a) => (a.id === updated.id ? updated : a)));
    } catch (e) {
      logClientError("transactions.receipt_item_category_failed", e, { module: "transactions.detail" });
      toast.error("Couldn't reach the server. Please try again.");
    } finally {
      setEditingItemKey(null);
    }
  }

  /** Set the receipt's suggested category — explicit tap only. */
  async function handleSetCategory(attachmentId: string, category: { id: string; name: string }) {
    setSettingCategoryId(attachmentId);
    let result: Awaited<ReturnType<typeof updateTransactionCategory>>;
    try {
      result = await updateTransactionCategory(transactionId, category.id);
    } catch (e) {
      logClientError("transactions.receipt_set_category_failed", e, { module: "transactions.detail" });
      setSettingCategoryId(null);
      toastActionError(e, "Couldn't reach the server. Please try again.");
      return;
    }
    setSettingCategoryId(null);
    const err = (result as { error?: string } | null)?.error;
    if (err) {
      toast.error(err);
      return;
    }
    toast.success(`${category.name} set from receipt`);
    router.refresh();
  }

  // Attachments the user can (re)scan: a failed pass, a pre-feature upload
  // with no extraction field, or an unsupported PDF (digital PDFs read via
  // the text-layer path since 2026-07-15b — pre-existing rows were stamped
  // unsupported without trying it). skipped_opt_out renders nothing
  // (respect the opt-out silently).
  const scannable = attachments.filter(
    (a) =>
      (a.contentType.startsWith("image/") && (!a.extraction || a.extraction.status === "failed")) ||
      (a.contentType === "application/pdf" &&
        (!a.extraction || a.extraction.status === "failed" || a.extraction.status === "unsupported")),
  );

  // `unsupported` was silently invisible at launch and the very first real
  // upload (a PDF) read as "nothing happened" — say why instead. Since the
  // 2026-07-15b text-layer path, an unsupported PDF specifically means a
  // SCANNED pdf with no selectable text (digital PDFs extract fine).
  const unsupportedPdfCount = attachments.filter(
    (a) => a.extraction?.status === "unsupported" && a.contentType === "application/pdf",
  ).length;
  const nonReceiptImageCount = attachments.filter(
    (a) => a.extraction?.status === "unsupported" && a.contentType.startsWith("image/"),
  ).length;

  const doneAttachments = attachments.filter(
    (a): a is AttachmentItem & { extraction: Extraction } => a.extraction?.status === "done",
  );

  const addTileClass = (extra: string) =>
    `flex-col items-center justify-center gap-1 w-20 h-20 shrink-0 rounded-lg border border-dashed border-stone-200 dark:border-white/8 text-gray-400 dark:text-ink-50/50 transition-colors ${extra} ${
      uploading
        ? "cursor-not-allowed opacity-70"
        : "cursor-pointer hover:text-brand-green hover:border-brand-green dark:hover:text-mint dark:hover:border-mint"
    }`;

  return (
    <Card bordered className="p-5 sm:p-6">
      <div className="flex items-center justify-between gap-3 mb-3">
        <h2 className="text-sm font-bold text-brand-black dark:text-ink-50">Receipts</h2>
        {attachments.length > 0 && (
          <span className="text-xs text-gray-500 dark:text-ink-50/65">
            {attachments.length} of {MAX_PER_TXN}
          </span>
        )}
      </div>

      <div className="flex flex-wrap gap-3">
        {attachments.map((a) => {
          const isImage = a.contentType.startsWith("image/");
          return (
            <div key={a.id} className="relative group/tile shrink-0">
              {isImage ? (
                <button
                  type="button"
                  onClick={() => setLightboxId(a.id)}
                  aria-label={`View ${a.filename}`}
                  className="block rounded-lg focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-green"
                >
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={`/api/attachments/${a.id}`}
                    loading="lazy"
                    decoding="async"
                    className="w-20 h-20 rounded-lg object-cover border border-stone-100 dark:border-white/8"
                    alt={a.filename}
                  />
                </button>
              ) : (
                <a
                  href={`/api/attachments/${a.id}`}
                  target="_blank"
                  rel="noopener"
                  aria-label={`Open ${a.filename} in a new tab`}
                  className="flex flex-col items-center justify-center gap-0.5 w-20 h-20 rounded-lg border border-stone-100 dark:border-white/8 bg-stone-50 dark:bg-ink-750 px-1.5 text-center hover:bg-stone-100 dark:hover:bg-ink-700 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-green"
                >
                  <span aria-hidden="true" className="text-2xl leading-none">📄</span>
                  <span className="text-[9px] leading-tight text-gray-500 dark:text-ink-50/65 line-clamp-2 break-all">
                    {a.filename}
                  </span>
                </a>
              )}
              <button
                type="button"
                onClick={() => setConfirmDeleteId(a.id)}
                aria-label={`Remove ${a.filename}`}
                className="absolute -top-1.5 -right-1.5 flex items-center justify-center w-5 h-5 rounded-full bg-white dark:bg-ink-800 text-rose-600 dark:text-rose-400 text-[10px] leading-none shadow-sm ring-1 ring-stone-200 dark:ring-white/10 opacity-70 group-hover/tile:opacity-100 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-400 transition-opacity"
              >
                ✕
              </button>
            </div>
          );
        })}

        {attachments.length < MAX_PER_TXN && (
          <label
            className={addTileClass("flex")}
            title={isPlus
              ? "Add a receipt — Compound reads the merchant, total, and line items and suggests a category or split"
              : "Add a receipt or document to keep with this transaction"}
          >
            {uploading ? (
              <Spinner className="w-5 h-5 animate-spin text-brand-green dark:text-mint" />
            ) : (
              <>
                <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4v16m8-8H4" />
                </svg>
                <span className="text-[10px] font-medium">Add</span>
              </>
            )}
            <input
              type="file"
              accept="image/jpeg,image/png,image/webp,application/pdf"
              className="hidden"
              disabled={uploading}
              aria-label="Add a receipt"
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = "";
                if (file) void handleFile(file);
              }}
            />
          </label>
        )}

        {/* Small screens only: a second add-affordance whose input opens the
            camera directly on mobile browsers (capture="environment"). The
            generic tile above stays for gallery/file picks on every size. */}
        {attachments.length < MAX_PER_TXN && (
          <label className={addTileClass("sm:hidden flex")}>
            {uploading ? (
              <Spinner className="w-5 h-5 animate-spin text-brand-green dark:text-mint" />
            ) : (
              <>
                <span aria-hidden="true" className="text-xl leading-none">📷</span>
                <span className="text-[10px] font-medium">Take photo</span>
              </>
            )}
            <input
              type="file"
              accept="image/*"
              capture="environment"
              className="hidden"
              disabled={uploading}
              aria-label="Take a photo of a receipt"
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = "";
                if (file) void handleFile(file);
              }}
            />
          </label>
        )}
      </div>

      {attachments.length === 0 && (
        <p className="text-xs text-gray-500 dark:text-ink-50/65 mt-2">
          Attach a receipt, invoice, or photo (JPEG, PNG, WebP, or PDF — 5 MB max).{" "}
          {isPlus ? (
            <>Compound reads the merchant, total, and line items, checks them against this
            charge, and suggests a category or a split — nothing is applied without your tap.</>
          ) : (
            <>
              On{" "}
              <a href="/app/settings/billing" className="font-medium text-brand-green dark:text-mint hover:underline">
                Compound Plus
              </a>
              , receipts are also read automatically — merchant, total, and line items — to
              suggest categories and splits.
            </>
          )}
        </p>
      )}

      {/* Vision pass in flight — the effect above refreshes at ~6s/~14s so
          the extracted details fill in without user action. */}
      {hasPending && (
        <p className="mt-3 flex items-center gap-2 text-xs text-gray-500 dark:text-ink-50/65">
          <Spinner className="w-3.5 h-3.5 animate-spin text-brand-green dark:text-mint" />
          {pendingLabel}
        </p>
      )}

      {/* Unscannable states — say why nothing was read, never leave silence. */}
      {unsupportedPdfCount > 0 && (
        <p className="mt-3 text-xs text-gray-500 dark:text-ink-50/65">
          This PDF looks like a scan without selectable text, so it couldn&rsquo;t be read —
          a photo of the receipt works for automatic reading.
        </p>
      )}
      {nonReceiptImageCount > 0 && (
        <p className="mt-3 text-xs text-gray-500 dark:text-ink-50/65">
          {nonReceiptImageCount === 1 ? "One image" : "Some images"} didn&rsquo;t look like a
          receipt, so no details were read.
        </p>
      )}

      {/* Failed / never-scanned image attachments: explicit re-scan only.
          Non-Plus viewers get one upsell line instead of per-file buttons —
          the server 402s the scan route for them anyway. */}
      {scannable.length > 0 && !isPlus && (
        <p className="mt-3 text-xs text-gray-500 dark:text-ink-50/65">
          Automatic receipt reading (merchant, total, and line items) is a{" "}
          <a href="/app/settings/billing" className="font-medium text-brand-green dark:text-mint hover:underline">
            Compound Plus
          </a>{" "}
          feature — your attachments are saved and ready to scan if you upgrade.
        </p>
      )}
      {scannable.length > 0 && isPlus && (
        <div className="mt-3 space-y-1">
          {scannable.map((a) => (
            <div key={a.id} className="flex items-center gap-2 text-xs text-gray-500 dark:text-ink-50/65">
              <span className="truncate max-w-[14rem]">{a.filename}</span>
              {scanningId === a.id ? (
                <span className="inline-flex items-center gap-1.5 shrink-0">
                  <Spinner className="w-3 h-3 animate-spin text-brand-green dark:text-mint" />
                  Scanning…
                </span>
              ) : (
                <button
                  type="button"
                  onClick={() => void handleScan(a.id)}
                  disabled={scanningId !== null}
                  className="shrink-0 font-medium text-gray-500 dark:text-ink-50/65 hover:text-brand-green dark:hover:text-mint transition-colors disabled:opacity-50"
                >
                  Scan receipt
                </button>
              )}
            </div>
          ))}
        </div>
      )}

      {/* ── Receipt intelligence (extraction status 'done') ──────────────── */}
      {doneAttachments.length > 0 && (
        <div className="mt-4 space-y-4" aria-label={`Receipt details for ${merchantLabel}`}>
          {doneAttachments.map((a) => {
            const ex = a.extraction;
            const items = ex.items ?? [];
            const suggestedSplit = ex.suggestedSplit ?? null;
            const suggestedCategory = ex.suggestedCategory ?? null;
            const collapsed = items.length > ITEMS_COLLAPSE_THRESHOLD && !expandedItems[a.id];
            return (
              <div key={a.id} className="pt-3 border-t border-stone-100 dark:border-white/8">
                <p className="text-xs font-semibold text-brand-black dark:text-ink-50">
                  Receipt: {ex.merchant ?? a.filename}
                  {ex.totalCents != null && (
                    <span className="font-normal text-gray-500 dark:text-ink-50/65"> · {fmt(ex.totalCents)}</span>
                  )}
                  {ex.totalMatch === true && (
                    <span className="ml-2 font-medium text-brand-green dark:text-mint">✓ matches this charge</span>
                  )}
                </p>
                {ex.totalMatch === false && ex.totalCents != null && (
                  <p className="mt-1 text-xs text-amber-600 dark:text-amber-400">
                    Receipt total {fmt(ex.totalCents)} differs from this charge ({fmt(txnAmountCents)}) — a tip or a
                    different receipt?
                  </p>
                )}

                {items.length > 0 && (
                  <div className="mt-2">
                    {collapsed ? (
                      <button
                        type="button"
                        onClick={() => setExpandedItems((prev) => ({ ...prev, [a.id]: true }))}
                        className="text-xs font-medium text-gray-500 dark:text-ink-50/65 hover:text-brand-black dark:hover:text-ink-50 transition-colors"
                      >
                        Show {items.length} items
                      </button>
                    ) : (
                      <>
                        <div className="divide-y divide-stone-100 dark:divide-white/8">
                          {items.map((it, i) => (
                            <div key={i} className="py-1.5 flex items-center justify-between gap-3 text-xs">
                              <span className="flex items-center gap-1.5 min-w-0">
                                <span className="truncate text-gray-600 dark:text-ink-50/80">{it.name}</span>
                                {/* Editable tag (2026-07-16): the chip is a select over the
                                    household's categories — the user's correction of the
                                    model's guess. `index` missing (stale pre-deploy data in
                                    the local list) degrades to the old read-only chip. */}
                                {typeof it.index === "number" ? (
                                  <select
                                    value={it.categoryId ?? ""}
                                    disabled={editingItemKey !== null}
                                    aria-label={`Category for ${it.name}`}
                                    onChange={(e) => void handleItemCategory(a.id, it.index as number, e.target.value || null)}
                                    className={`shrink-0 max-w-[9rem] truncate appearance-none text-[10px] px-1.5 py-0.5 rounded-md border-0 cursor-pointer bg-stone-100 dark:bg-ink-750 hover:bg-stone-200 dark:hover:bg-ink-700 transition-colors disabled:opacity-60 disabled:cursor-wait ${
                                      it.categoryId
                                        ? "text-gray-500 dark:text-ink-50/65"
                                        : "text-gray-400 dark:text-ink-50/45"
                                    } ${editingItemKey === `${a.id}:${it.index}` ? "animate-pulse" : ""}`}
                                  >
                                    <option value="">No category</option>
                                    <CategoryOptions categories={categories} />
                                  </select>
                                ) : (
                                  it.categoryName && (
                                    <span className="shrink-0 text-[10px] px-1.5 py-0.5 rounded-md bg-stone-100 dark:bg-ink-750 text-gray-500 dark:text-ink-50/65">
                                      {it.categoryName}
                                    </span>
                                  )
                                )}
                              </span>
                              <span className="shrink-0 font-medium text-gray-600 dark:text-ink-50/80">
                                {fmt(it.amountCents)}
                              </span>
                            </div>
                          ))}
                        </div>
                        {items.length > ITEMS_COLLAPSE_THRESHOLD && (
                          <button
                            type="button"
                            onClick={() => setExpandedItems((prev) => ({ ...prev, [a.id]: false }))}
                            className="mt-1 text-xs font-medium text-gray-500 dark:text-ink-50/65 hover:text-brand-black dark:hover:text-ink-50 transition-colors"
                          >
                            Hide items
                          </button>
                        )}
                      </>
                    )}
                  </div>
                )}

                {/* Suggested split — never shown together with the single-
                    category suggestion, and never auto-applied. Two rows
                    minimum: splitTransaction rejects fewer. */}
                {suggestedSplit && suggestedSplit.length >= 2 && (
                  <div className="mt-3 bg-stone-50 dark:bg-ink-750 rounded-lg p-3">
                    <p className="text-xs font-medium text-brand-black dark:text-ink-50 mb-1.5">
                      This receipt spans {suggestedSplit.length} categories:
                    </p>
                    <div className="space-y-0.5 mb-2.5">
                      {suggestedSplit.map((r, i) => (
                        <p key={i} className="text-xs text-gray-500 dark:text-ink-50/65">
                          {r.categoryName ?? "Uncategorized"} — {fmt(r.amountCents)}
                        </p>
                      ))}
                    </div>
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      loading={applyingSplitId === a.id}
                      disabled={applyingSplitId !== null || settingCategoryId !== null}
                      onClick={() => void handleApplySplit(a.id, suggestedSplit)}
                    >
                      Apply split
                    </Button>
                  </div>
                )}

                {/* Single-category suggestion — only when there is NO split
                    suggestion at all. */}
                {suggestedSplit === null && suggestedCategory && (
                  <div className="mt-3 bg-stone-50 dark:bg-ink-750 rounded-lg p-3 flex flex-wrap items-center gap-x-3 gap-y-2">
                    <p className="text-xs text-brand-black dark:text-ink-50">Looks like {suggestedCategory.name}</p>
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      loading={settingCategoryId === a.id}
                      disabled={applyingSplitId !== null || settingCategoryId !== null}
                      onClick={() => void handleSetCategory(a.id, suggestedCategory)}
                    >
                      Set category
                    </Button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Delete confirmation — shared dialog, keyed by confirmDeleteId. */}
      <Dialog
        open={confirmDeleteId !== null}
        onClose={() => setConfirmDeleteId(null)}
        title="Remove this receipt?"
        footer={
          <>
            <Button type="button" variant="neutral" size="sm" onClick={() => setConfirmDeleteId(null)}>
              Cancel
            </Button>
            <Button
              type="button"
              variant="destructive"
              size="sm"
              loading={deletingId !== null && deletingId === confirmDeleteId}
              onClick={handleConfirmDelete}
            >
              Remove
            </Button>
          </>
        }
      >
        <p className="text-sm leading-relaxed">
          {confirmDeleteAttachment
            ? <>&ldquo;{confirmDeleteAttachment.filename}&rdquo; will be removed permanently.</>
            : "This receipt will be removed permanently."}
        </p>
      </Dialog>

      {/* Lightbox — full-size preview, same-origin so auth cookies stream
          the image without any extra wiring. */}
      <Dialog open={lightboxAttachment !== null} onClose={() => setLightboxId(null)} title={lightboxAttachment?.filename} size="lg">
        {lightboxAttachment && (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={`/api/attachments/${lightboxAttachment.id}`}
            alt={lightboxAttachment.filename}
            className="mx-auto max-h-[70vh] max-w-full object-contain rounded-lg"
          />
        )}
      </Dialog>
    </Card>
  );
}
