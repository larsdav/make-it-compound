"use client";

/**
 * One-page client financial snapshot PDF.
 *
 * Used by coaches at the top of /coach/clients/[id] to print or hand off
 * during a session. Server-rendered via Cloudflare Browser Rendering —
 * see app/api/coach/clients/[clientId]/snapshot-pdf/route.ts.
 */

import { useState } from "react";
import { useParams } from "next/navigation";
import { toast } from "sonner";
import { logger } from "@/lib/log";

const log = logger.child({ module: "components.coach.client-snapshot-pdf-button" });

interface AccountRow {
  name: string;
  subtype: string;
  balanceCents: number;
}

interface GoalRow {
  name: string;
  emoji: string | null;
  currentCents: number;
  targetCents: number;
  pct: number;
  targetDate: string | null;
  monthlyNeeded: number | null;
  onTrack: boolean | null;
}

interface TrendPoint {
  month:   string; // YYYY-MM
  income:  number; // cents
  expense: number; // cents
}

interface Props {
  clientName:    string;
  totalAssets:   number;
  totalDebt:     number;
  totalBudgeted: number;
  accounts:      AccountRow[];
  goals:         GoalRow[];
  /** Last 6 calendar months of income vs expense (oldest → newest). Empty
   *  when there's no activity to chart. Mirrors the on-screen trend. */
  spendingTrend: TrendPoint[];
}

export default function ClientSnapshotPdfButton(props: Props) {
  const [generating, setGenerating] = useState(false);
  const params = useParams<{ id?: string }>();
  const clientId = params?.id;

  async function generate() {
    if (!clientId) {
      toast.error("Missing client id");
      return;
    }
    setGenerating(true);
    try {
      const res = await fetch(`/api/coach/clients/${clientId}/snapshot-pdf`, {
        method:  "POST",
        headers: { "Content-Type": "application/json" },
        body:    JSON.stringify({
          clientName:         props.clientName,
          totalAssetsCents:   props.totalAssets,
          totalDebtCents:     props.totalDebt,
          totalBudgetedCents: props.totalBudgeted,
          accounts:           props.accounts,
          goals:              props.goals.map((g) => ({
            name:         g.name,
            emoji:        g.emoji,
            currentCents: g.currentCents,
            targetCents:  g.targetCents,
            pct:          g.pct,
            onTrack:      g.onTrack,
          })),
          spendingTrend:      props.spendingTrend,
        }),
      });
      if (!res.ok) {
        toast.error(res.status === 404 ? "Not authorized" : "Could not generate PDF");
        return;
      }
      const blob = await res.blob();
      const safeName = props.clientName.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "client";
      const dateStamp = new Date().toISOString().slice(0, 10);
      triggerDownload(blob, `snapshot-${safeName}-${dateStamp}.pdf`);
      toast.success("Snapshot saved");
    } catch (err) {
      log.error("pdf_generate_failed", { err });
      toast.error("Could not generate PDF");
    } finally {
      setGenerating(false);
    }
  }

  return (
    <button
      type="button"
      onClick={generate}
      disabled={generating}
      title="Download a one-page financial snapshot to print or hand to the client"
      className="inline-flex items-center justify-center gap-1.5 self-start sm:self-auto px-4 py-2 rounded-lg border-2 border-brand-green dark:border-emerald-400 text-brand-green dark:text-emerald-400 text-xs sm:text-sm font-semibold hover:bg-brand-green/5 dark:hover:bg-emerald-400/10 disabled:opacity-50 min-h-[40px]"
    >
      <span aria-hidden="true">📄</span>
      {generating ? "Generating…" : "Download snapshot PDF"}
    </button>
  );
}

function triggerDownload(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
