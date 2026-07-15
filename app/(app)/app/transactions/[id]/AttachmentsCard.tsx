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
 *
 * This component owns its own local list (seeded from the server-rendered
 * `initial` prop) rather than round-tripping through router.refresh() —
 * every mutation's response already carries the authoritative state.
 */

import { useState } from "react";
import { toast } from "sonner";
import Card from "@/components/ui/Card";
import Button from "@/components/ui/Button";
import Dialog from "@/components/ui/Dialog";
import { logClientError } from "@/lib/log-client";
import type { TransactionDetailResponse } from "@/schemas/api/responses";

type AttachmentItem = NonNullable<TransactionDetailResponse["attachments"]>[number];

/** Mirrors ATTACHMENT_MAX_BYTES / ATTACHMENT_MAX_PER_TXN in
 *  lib/transactions/attachments.ts. Duplicated (not imported) so this client
 *  bundle never pulls in that module's server-only R2/D1 imports — the
 *  server remains the sole enforcement point; these only drive the client
 *  hint + an early bail before a wasted upload round trip. */
const MAX_BYTES = 5 * 1024 * 1024;
const MAX_PER_TXN = 3;

interface Props {
  transactionId: string;
  initial: AttachmentItem[];
}

export default function AttachmentsCard({ transactionId, initial }: Props) {
  const [attachments, setAttachments] = useState<AttachmentItem[]>(initial);
  const [uploading, setUploading] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [lightboxId, setLightboxId] = useState<string | null>(null);

  const confirmDeleteAttachment = attachments.find((a) => a.id === confirmDeleteId) ?? null;
  const lightboxAttachment = attachments.find((a) => a.id === lightboxId) ?? null;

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
            className={`flex flex-col items-center justify-center gap-1 w-20 h-20 shrink-0 rounded-lg border border-dashed border-stone-200 dark:border-white/8 text-gray-400 dark:text-ink-50/50 transition-colors ${
              uploading
                ? "cursor-not-allowed opacity-70"
                : "cursor-pointer hover:text-brand-green hover:border-brand-green dark:hover:text-mint dark:hover:border-mint"
            }`}
          >
            {uploading ? (
              <svg className="w-5 h-5 animate-spin text-brand-green dark:text-mint" fill="none" viewBox="0 0 24 24" aria-hidden="true">
                <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8H4z" />
              </svg>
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
      </div>

      {attachments.length === 0 && (
        <p className="text-xs text-gray-500 dark:text-ink-50/65 mt-2">
          Attach a receipt, invoice, or photo (JPEG, PNG, WebP, or PDF — 5 MB max).
        </p>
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
