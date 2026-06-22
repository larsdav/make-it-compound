"use client";

/**
 * Budget bucket drill-down slide-over (web) — "tap an envelope / category /
 * bucket to see the transactions inside it". Shared across all four
 * mapping-method dashboards (envelope, zero-based, 50/30/20, custom); each
 * dashboard renders ONE of these and drives it via the `bucketId` it sets when
 * a row is clicked.
 *
 * Fetches GET /api/budget/bucket-transactions?bucket_id=<id>. The header's
 * `spentCents` reconciles EXACTLY to the row's on-screen spend bar (the
 * server mirrors each method's spend helper — refunds included for envelope,
 * excluded for the others).
 *
 * Tapping a transaction closes the sheet and navigates to the transactions
 * list filtered to that merchant (`/app/transactions?q=…`, the same idiom the
 * analytics page uses) — web has no per-transaction detail route, so this is
 * the place to act on it (categorize, split, exclude). Mobile's mirror sheet
 * pushes the dedicated transaction-detail screen instead.
 */

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { fmtCents, fmtDateShort } from "@/lib/format";
import MerchantAvatar from "@/components/app/MerchantAvatar";
import type { BucketTransactionsResponse } from "@/schemas/api/responses";

interface Props {
  /** The bucket to show; null = sheet closed. */
  bucketId: string | null;
  /** Optimistic header values while the fetch is in flight (from the row the
   *  user clicked) so the sheet opens instantly with the right name/amount. */
  fallbackName?: string;
  fallbackSpentCents?: number;
  onClose: () => void;
}

export default function BucketTransactionsSheet({
  bucketId,
  fallbackName,
  fallbackSpentCents,
  onClose,
}: Props) {
  // Keep the result tagged with the bucket it belongs to, so a stale fetch
  // for a previously-opened bucket never paints over the current one and we
  // never need to reset state synchronously when bucketId changes.
  const [result, setResult] = useState<{ id: string; payload: BucketTransactionsResponse | "error" } | null>(null);
  const router = useRouter();

  useEffect(() => {
    if (!bucketId) return;
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(
          `/api/budget/bucket-transactions?bucket_id=${encodeURIComponent(bucketId)}`,
        );
        if (!res.ok) throw new Error(String(res.status));
        const json = (await res.json()) as BucketTransactionsResponse;
        if (!cancelled) setResult({ id: bucketId, payload: json });
      } catch {
        if (!cancelled) setResult({ id: bucketId, payload: "error" });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [bucketId]);

  const loaded = result && result.id === bucketId ? result.payload : null;
  const failed = loaded === "error";
  const data = loaded && loaded !== "error" ? loaded : null;

  // Close on Escape while open.
  useEffect(() => {
    if (!bucketId) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [bucketId, onClose]);

  if (!bucketId) return null;

  const name = data?.bucketName ?? fallbackName ?? "Bucket";
  const spent = data?.spentCents ?? fallbackSpentCents ?? 0;

  return (
    <div className="fixed inset-0 z-50 flex justify-end" role="dialog" aria-modal="true" aria-label={`${name} transactions`}>
      {/* Backdrop */}
      <button
        type="button"
        aria-label="Close"
        onClick={onClose}
        className="absolute inset-0 bg-black/40 backdrop-blur-[1px]"
      />
      <aside className="relative w-full max-w-md h-full bg-white dark:bg-ink-800 shadow-2xl flex flex-col animate-[slideIn_.2s_ease-out]">
        {/* Header */}
        <div className="flex items-start justify-between gap-3 p-5 border-b border-stone-200/70 dark:border-white/8">
          <div className="min-w-0">
            <h2 className="text-base font-semibold text-brand-black dark:text-ink-50 truncate">{name}</h2>
            <p className="text-sm text-gray-500 dark:text-ink-50/65 mt-0.5">
              <strong className="text-brand-black dark:text-ink-50">{fmtCents(spent)}</strong> spent this month
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="shrink-0 -mr-1 -mt-1 p-2 rounded-lg text-gray-400 dark:text-ink-50/45 hover:text-brand-black dark:hover:text-ink-50 hover:bg-stone-100 dark:hover:bg-ink-750 transition-colors min-h-[40px] min-w-[40px]"
          >
            ✕
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-3">
          {failed ? (
            <div className="p-6 text-center">
              <p className="text-sm text-gray-500 dark:text-ink-50/65">Couldn&apos;t load these transactions.</p>
            </div>
          ) : !data ? (
            <ul className="space-y-1" aria-label="Loading">
              {[0, 1, 2, 3, 4].map((i) => (
                <li
                  key={i}
                  className="h-14 rounded-xl bg-stone-100 dark:bg-ink-700 animate-pulse"
                  style={{ animationDelay: `${i * 80}ms` }}
                />
              ))}
            </ul>
          ) : data.transactions.length === 0 ? (
            <div className="p-6 text-center">
              <p className="text-sm text-gray-500 dark:text-ink-50/65">
                No transactions in this bucket yet this month.
              </p>
            </div>
          ) : (
            <ul className="space-y-0.5">
              {data.transactions.map((t) => {
                const isRefund = t.amountCents < 0;
                const merchant = t.merchantName ?? t.name;
                return (
                  <li key={t.id}>
                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        router.push(`/app/transactions?q=${encodeURIComponent(merchant)}`);
                      }}
                      aria-label={`Manage ${merchant} in transactions`}
                      className="w-full flex items-center gap-3 px-2 py-2 rounded-xl text-left hover:bg-stone-50 dark:hover:bg-ink-750 transition-colors"
                    >
                      <MerchantAvatar logoUrl={t.logoUrl} icon="🛍️" color={null} size="sm" />
                      <div className="min-w-0 flex-1">
                        <p className="text-sm text-brand-black dark:text-ink-50 truncate">
                          {merchant}
                        </p>
                        <p className="text-xs text-gray-500 dark:text-ink-50/65">
                          {fmtDateShort(t.date)}
                          {t.mappingSource === "ai" && (
                            <span className="ml-1.5 text-[10px] font-semibold px-1 py-0.5 rounded bg-amber-100 text-amber-700 dark:bg-amber-400/15 dark:text-amber-400">
                              AI
                            </span>
                          )}
                          {t.pending && <span className="ml-1.5 italic">pending</span>}
                        </p>
                      </div>
                      <span
                        className={`text-sm font-medium shrink-0 ${
                          isRefund
                            ? "text-emerald-600 dark:text-emerald-400"
                            : "text-brand-black dark:text-ink-50"
                        }`}
                      >
                        {isRefund ? "+" : ""}
                        {fmtCents(Math.abs(t.amountCents))}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </aside>
    </div>
  );
}
