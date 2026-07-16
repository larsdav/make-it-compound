"use client";

/**
 * Receipt peek from the transactions LIST (2026-07-16) — clicking a row's 📎
 * badge opens this dialog instead of forcing a navigation to the detail
 * page. Fetches the existing detail endpoint ON DEMAND (the list payload
 * carries only the attachment count), then renders the receipt(s) read-only:
 * image preview / PDF link, extracted merchant/total/match, and the line
 * items. All EDITING (chip corrections, apply split/category, re-scan,
 * delete) stays on the detail page — the footer links there.
 */

import { useEffect, useState } from "react";
import Link from "next/link";
import Dialog from "@/components/ui/Dialog";
import { logClientError } from "@/lib/log-client";
import type { TransactionDetailResponse } from "@/schemas/api/responses";

type AttachmentItem = NonNullable<TransactionDetailResponse["attachments"]>[number];

interface Props {
  open: boolean;
  onClose: () => void;
  transactionId: string;
  merchantLabel: string;
}

function fmt(cents: number): string {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(Math.abs(cents) / 100);
}

export default function ReceiptPeekDialog({ open, onClose, transactionId, merchantLabel }: Props) {
  const [attachments, setAttachments] = useState<AttachmentItem[] | null>(null);
  const [error, setError] = useState(false);

  // Fetch on first open only; reset when the dialog closes so a re-open
  // after an upload/delete elsewhere shows fresh state.
  useEffect(() => {
    if (!open) {
      setAttachments(null);
      setError(false);
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(`/api/transactions/${transactionId}`);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const body = (await res.json()) as TransactionDetailResponse;
        if (!cancelled) setAttachments(body.attachments ?? []);
      } catch (e) {
        logClientError("transactions.receipt_peek_failed", e, { module: "transactions.list" });
        if (!cancelled) setError(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [open, transactionId]);

  return (
    <Dialog open={open} onClose={onClose} title={`Receipts — ${merchantLabel}`} size="lg">
      {error ? (
        <p className="text-sm text-gray-500 dark:text-ink-50/65">
          Couldn&rsquo;t load the receipts. Please try again.
        </p>
      ) : attachments === null ? (
        /* Wireframe of the loaded layout (skeleton rule): image block + a
           few item lines. */
        <div className="animate-pulse space-y-3" aria-label="Loading receipts">
          <div className="h-40 rounded-lg bg-stone-100 dark:bg-ink-700" />
          <div className="h-3 w-1/2 rounded bg-stone-100 dark:bg-ink-700" />
          <div className="h-3 w-2/3 rounded bg-stone-100 dark:bg-ink-700" />
          <div className="h-3 w-1/3 rounded bg-stone-100 dark:bg-ink-700" />
        </div>
      ) : attachments.length === 0 ? (
        <p className="text-sm text-gray-500 dark:text-ink-50/65">No receipts on this transaction.</p>
      ) : (
        <div className="space-y-5">
          {attachments.map((a) => {
            const ex = a.extraction;
            const items = ex?.status === "done" ? ex.items ?? [] : [];
            return (
              <div key={a.id}>
                {a.contentType.startsWith("image/") ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={`/api/attachments/${a.id}`}
                    alt={a.filename}
                    loading="lazy"
                    decoding="async"
                    className="mx-auto max-h-[40vh] max-w-full object-contain rounded-lg border border-stone-100 dark:border-white/8"
                  />
                ) : (
                  <a
                    href={`/api/attachments/${a.id}`}
                    target="_blank"
                    rel="noopener"
                    className="inline-flex items-center gap-2 text-sm font-medium text-brand-green dark:text-mint hover:underline"
                  >
                    <span aria-hidden="true">📄</span> Open {a.filename}
                  </a>
                )}

                {ex?.status === "done" && (
                  <div className="mt-3">
                    <p className="text-xs font-semibold text-brand-black dark:text-ink-50">
                      {ex.merchant ?? a.filename}
                      {ex.totalCents != null && (
                        <span className="font-normal text-gray-500 dark:text-ink-50/65"> · {fmt(ex.totalCents)}</span>
                      )}
                      {ex.totalMatch === true && (
                        <span className="ml-2 font-medium text-brand-green dark:text-mint">✓ matches this charge</span>
                      )}
                    </p>
                    {items.length > 0 && (
                      <div className="mt-1.5 divide-y divide-stone-100 dark:divide-white/8">
                        {items.map((it, i) => (
                          <div key={i} className="py-1 flex items-center justify-between gap-3 text-xs">
                            <span className="flex items-center gap-1.5 min-w-0">
                              <span className="truncate text-gray-600 dark:text-ink-50/80">{it.name}</span>
                              {it.categoryName && (
                                <span className="shrink-0 text-[10px] px-1.5 py-0.5 rounded-md bg-stone-100 dark:bg-ink-750 text-gray-500 dark:text-ink-50/65">
                                  {it.categoryName}
                                </span>
                              )}
                            </span>
                            <span className="shrink-0 font-medium text-gray-600 dark:text-ink-50/80">
                              {fmt(it.amountCents)}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
          <p className="text-xs text-gray-500 dark:text-ink-50/65">
            <Link
              href={`/app/transactions/${transactionId}`}
              className="font-medium text-brand-green dark:text-mint hover:underline"
            >
              Open transaction details
            </Link>{" "}
            to edit item categories, apply suggestions, or manage receipts.
          </p>
        </div>
      )}
    </Dialog>
  );
}
