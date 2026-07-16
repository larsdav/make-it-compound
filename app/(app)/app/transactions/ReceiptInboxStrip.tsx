"use client";

/**
 * Receipt Inbox strip (migration 0139) — capture-first receipts uploaded
 * with no transaction chosen yet, sitting above the transaction list so a
 * user who just snapped a photo at checkout can drop it in immediately and
 * match it later once the charge posts.
 *
 * Self-contained: fetches its own data (GET /api/receipts/inbox) rather than
 * taking props, so it can be mounted anywhere on the page without the server
 * component needing to know about it. Strictly an enhancement — the page's
 * own skeleton covers the initial load, so THIS component renders nothing
 * while its own fetch is in flight (no second skeleton stacked on top).
 *
 * Three shapes, driven by `receipts` + `loading`:
 *   - loading (first fetch in flight) — render nothing.
 *   - loaded, empty — a slim right-aligned "Add receipt" ghost row (no card
 *     chrome) so upload stays reachable even with nothing in the inbox yet.
 *   - loaded, non-empty — a bordered card headed "Receipt inbox" + count,
 *     one row per receipt with its extraction summary and suggested
 *     transaction matches (amount ±max($1,2%), date ±3 days,
 *     lib/transactions/receipt-inbox.ts). Matching is always an explicit
 *     "Attach" tap — nothing here is auto-applied.
 *
 * While any receipt's extraction is still `pending` the list re-fetches at
 * ~6s/~14s (mirrors AttachmentsCard's polling pattern) so the summary and
 * candidates fill in without user action.
 */

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import Card from "@/components/ui/Card";
import Button from "@/components/ui/Button";
import Dialog from "@/components/ui/Dialog";
import { logClientError } from "@/lib/log-client";
import type { ReceiptInboxItem, ReceiptInboxResponse } from "@/schemas/api/responses";

/** Mirrors ATTACHMENT_MAX_BYTES in lib/transactions/attachments.ts. Duplicated
 *  (not imported) so this client bundle never pulls in the server-only
 *  R2/D1 attachments module — same pattern as AttachmentsCard. The server
 *  remains the sole enforcement point; this only avoids a wasted round trip. */
const MAX_BYTES = 5 * 1024 * 1024;

function fmt(cents: number): string {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(Math.abs(cents) / 100);
}

function formatDateShort(iso: string): string {
  const d = new Date(`${iso}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return iso;
  return new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" }).format(d);
}

/** "{merchant ?? filename} · {total} · {date}" — pieces that aren't known
 *  yet are simply omitted rather than showing a placeholder. */
function receiptSummary(r: ReceiptInboxItem): string {
  if (r.extraction?.status === "pending") return "Reading receipt…";
  const ex = r.extraction;
  const bits = [ex?.merchant ?? r.filename];
  if (ex?.totalCents != null) bits.push(fmt(ex.totalCents));
  if (ex?.date) bits.push(formatDateShort(ex.date));
  return bits.join(" · ");
}

function Spinner({ className }: { className: string }) {
  return (
    <svg className={className} fill="none" viewBox="0 0 24 24" aria-hidden="true">
      <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
      <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8H4z" />
    </svg>
  );
}

/** Shared upload-input trigger — a label wrapping a hidden file input.
 *  `mobileCapture` renders the camera-direct variant (sm:hidden, like
 *  AttachmentsCard's second add tile). */
function AddReceiptButton({
  uploading,
  onFile,
  mobileCapture = false,
}: {
  uploading: boolean;
  onFile: (file: File) => void;
  mobileCapture?: boolean;
}) {
  return (
    <label
      title="Save a receipt before it has a transaction — on Compound Plus it's read automatically and matched to the right charge for you to confirm"
      className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold border border-dashed border-stone-200 dark:border-white/8 text-gray-500 dark:text-ink-50/65 transition-colors ${
        mobileCapture ? "sm:hidden" : ""
      } ${
        uploading
          ? "cursor-not-allowed opacity-70"
          : "cursor-pointer hover:text-brand-green hover:border-brand-green dark:hover:text-mint dark:hover:border-mint"
      }`}
    >
      {uploading ? (
        <>
          <Spinner className="w-3.5 h-3.5 animate-spin text-brand-green dark:text-mint" />
          Uploading…
        </>
      ) : mobileCapture ? (
        <>📷 Take photo</>
      ) : (
        <>📎 Add receipt</>
      )}
      <input
        type="file"
        accept="image/jpeg,image/png,image/webp,application/pdf"
        {...(mobileCapture ? { capture: "environment" as const } : {})}
        className="hidden"
        disabled={uploading}
        aria-label={mobileCapture ? "Take a photo of a receipt" : "Add a receipt"}
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (file) onFile(file);
        }}
      />
    </label>
  );
}

export default function ReceiptInboxStrip() {
  const router = useRouter();
  const [receipts, setReceipts] = useState<ReceiptInboxItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [matchingId, setMatchingId] = useState<string | null>(null);
  const [dismissingId, setDismissingId] = useState<string | null>(null);
  const [confirmDismissId, setConfirmDismissId] = useState<string | null>(null);

  // `loading` only ever transitions true → false (the initial fetch); the
  // later poll-driven re-fetches below reuse loadInbox without touching it,
  // so a background refresh never re-triggers the "render nothing" branch.
  const loadInbox = useCallback(async () => {
    try {
      const res = await fetch("/api/receipts/inbox");
      if (!res.ok) return;
      const body = (await res.json()) as ReceiptInboxResponse;
      setReceipts(body.receipts);
    } catch (e) {
      logClientError("transactions.receipt_inbox_load_failed", e, { module: "transactions.receipt_inbox" });
    } finally {
      setLoading(false);
    }
  }, []);

  // Initial fetch on mount — deliberate setState-on-mount (loads the strip's
  // own data; there's no external subscription to attach to instead).
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void loadInbox();
  }, [loadInbox]);

  // Poll while any receipt's extraction is still running so the summary +
  // candidates fill in without the user having to do anything.
  const hasPending = receipts.some((r) => r.extraction?.status === "pending");
  useEffect(() => {
    if (!hasPending) return;
    const t1 = setTimeout(() => void loadInbox(), 6_000);
    const t2 = setTimeout(() => void loadInbox(), 14_000);
    const t3 = setTimeout(() => void loadInbox(), 28_000);
    const t4 = setTimeout(() => void loadInbox(), 50_000);
    const t5 = setTimeout(() => void loadInbox(), 80_000);
    const t6 = setTimeout(() => void loadInbox(), 115_000);
    return () => {
      for (const t of [t1, t2, t3, t4, t5, t6]) clearTimeout(t);
    };
  }, [hasPending, loadInbox]);

  async function handleUpload(file: File) {
    if (file.size > MAX_BYTES) {
      toast.error("File is too large (5 MB max).");
      return;
    }
    setUploading(true);
    try {
      const fd = new FormData();
      fd.append("file", file);
      const res = await fetch("/api/receipts/inbox", { method: "POST", body: fd });
      const body = (await res.json().catch(() => null)) as { error?: string; receipt?: ReceiptInboxItem } | null;
      if (!res.ok) {
        toast.error(body?.error ?? "Couldn't upload the receipt. Please try again.");
        return;
      }
      if (body?.receipt) {
        setReceipts((prev) => [body.receipt!, ...prev]);
      }
      toast.success("Receipt added");
    } catch (e) {
      logClientError("transactions.receipt_inbox_upload_failed", e, { module: "transactions.receipt_inbox" });
      toast.error("Couldn't reach the server. Please try again.");
    } finally {
      setUploading(false);
    }
  }

  async function handleAttach(receiptId: string, transactionId: string) {
    setMatchingId(receiptId);
    try {
      const res = await fetch(`/api/receipts/inbox/${receiptId}/match`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ transactionId }),
      });
      const body = (await res.json().catch(() => null)) as { error?: string } | null;
      if (!res.ok) {
        toast.error(body?.error ?? "Couldn't attach the receipt. Please try again.");
        return;
      }
      setReceipts((prev) => prev.filter((r) => r.id !== receiptId));
      toast.success("Receipt attached");
      router.refresh();
    } catch (e) {
      logClientError("transactions.receipt_inbox_match_failed", e, { module: "transactions.receipt_inbox" });
      toast.error("Couldn't reach the server. Please try again.");
    } finally {
      setMatchingId(null);
    }
  }

  async function handleConfirmDismiss() {
    const id = confirmDismissId;
    if (!id) return;
    setDismissingId(id);
    try {
      const res = await fetch(`/api/receipts/inbox/${id}`, { method: "DELETE" });
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { error?: string } | null;
        toast.error(body?.error ?? "Couldn't dismiss the receipt. Please try again.");
        return;
      }
      setReceipts((prev) => prev.filter((r) => r.id !== id));
      toast.success("Receipt dismissed");
      setConfirmDismissId(null);
    } catch (e) {
      logClientError("transactions.receipt_inbox_dismiss_failed", e, { module: "transactions.receipt_inbox" });
      toast.error("Couldn't reach the server. Please try again.");
    } finally {
      setDismissingId(null);
    }
  }

  const confirmDismissReceipt = receipts.find((r) => r.id === confirmDismissId) ?? null;
  const busy = matchingId !== null || dismissingId !== null;

  // Never a second skeleton — the page's own skeleton covers the initial
  // load; this strip is a pure enhancement on top of it.
  if (loading) return null;

  // Loaded + empty: keep the upload affordance reachable, no card chrome.
  if (receipts.length === 0) {
    return (
      <div className="mb-4 flex items-center justify-end gap-2">
        <AddReceiptButton uploading={uploading} onFile={(f) => void handleUpload(f)} />
        <AddReceiptButton uploading={uploading} onFile={(f) => void handleUpload(f)} mobileCapture />
      </div>
    );
  }

  return (
    <Card bordered className="mb-4 overflow-hidden">
      <div className="px-5 pt-4 pb-3 flex items-center justify-between gap-3 flex-wrap">
        <div className="flex items-center gap-2">
          <h2 className="text-sm font-bold text-brand-black dark:text-ink-50">Receipt inbox</h2>
          <span className="text-xs text-gray-400 dark:text-ink-50/50">
            {receipts.length} {receipts.length === 1 ? "receipt" : "receipts"}
          </span>
        </div>
        <div className="flex items-center gap-2">
          <AddReceiptButton uploading={uploading} onFile={(f) => void handleUpload(f)} />
          <AddReceiptButton uploading={uploading} onFile={(f) => void handleUpload(f)} mobileCapture />
        </div>
      </div>

      <div className="divide-y divide-stone-100 dark:divide-white/8">
        {receipts.map((r) => {
          const isImage = r.contentType.startsWith("image/");
          const showNoMatch = r.extraction && r.extraction.status !== "pending" && r.candidates.length === 0;
          return (
            <div key={r.id} className="px-5 py-3 flex gap-3">
              {isImage ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={`/api/receipts/inbox/${r.id}`}
                  alt={r.filename}
                  loading="lazy"
                  decoding="async"
                  className="w-12 h-12 shrink-0 rounded-lg object-cover border border-stone-100 dark:border-white/8"
                />
              ) : (
                <div className="w-12 h-12 shrink-0 rounded-lg border border-stone-100 dark:border-white/8 bg-stone-50 dark:bg-ink-750 flex items-center justify-center text-xl" aria-hidden="true">
                  📄
                </div>
              )}

              <div className="flex-1 min-w-0">
                <p className="text-sm text-brand-black dark:text-ink-50 truncate flex items-center gap-1.5">
                  {r.extraction?.status === "pending" && (
                    <Spinner className="w-3 h-3 animate-spin text-brand-green dark:text-mint shrink-0" />
                  )}
                  {receiptSummary(r)}
                </p>

                {r.candidates.length > 0 && (
                  <div className="mt-2 space-y-1.5">
                    {r.candidates.map((c) => (
                      <div
                        key={c.transactionId}
                        className="flex items-center justify-between gap-2 rounded-lg bg-stone-50 dark:bg-ink-750 px-2.5 py-1.5"
                      >
                        <span className="text-xs text-gray-600 dark:text-ink-50/80 truncate">
                          {c.name} · {fmt(c.amountCents)} · {formatDateShort(c.date)}
                        </span>
                        <Button
                          type="button"
                          variant="secondary"
                          size="sm"
                          className="shrink-0 px-3 py-1 text-xs"
                          loading={matchingId === r.id}
                          disabled={busy}
                          onClick={() => void handleAttach(r.id, c.transactionId)}
                        >
                          Attach
                        </Button>
                      </div>
                    ))}
                  </div>
                )}

                {showNoMatch && (
                  <p className="mt-2 text-xs text-gray-400 dark:text-ink-50/50">
                    No matching transaction found. Create the transaction, then attach from its detail page.
                  </p>
                )}
              </div>

              <button
                type="button"
                onClick={() => setConfirmDismissId(r.id)}
                aria-label={`Dismiss ${r.filename}`}
                disabled={dismissingId === r.id}
                className="shrink-0 self-start flex items-center justify-center w-6 h-6 rounded-full text-gray-400 dark:text-ink-50/50 hover:text-rose-500 hover:bg-rose-50 dark:hover:bg-rose-950/30 transition-colors disabled:opacity-50"
              >
                ✕
              </button>
            </div>
          );
        })}
      </div>

      <Dialog
        open={confirmDismissId !== null}
        onClose={() => setConfirmDismissId(null)}
        title="Dismiss this receipt?"
        footer={
          <>
            <Button type="button" variant="neutral" size="sm" onClick={() => setConfirmDismissId(null)}>
              Cancel
            </Button>
            <Button
              type="button"
              variant="destructive"
              size="sm"
              loading={dismissingId !== null && dismissingId === confirmDismissId}
              onClick={() => void handleConfirmDismiss()}
            >
              Dismiss
            </Button>
          </>
        }
      >
        <p className="text-sm leading-relaxed">
          {confirmDismissReceipt
            ? <>&ldquo;{confirmDismissReceipt.filename}&rdquo; will be deleted.</>
            : "This receipt will be deleted."}
        </p>
      </Dialog>
    </Card>
  );
}
