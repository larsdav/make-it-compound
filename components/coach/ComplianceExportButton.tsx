"use client";

/**
 * Coach compliance export — server-rendered PDF.
 *
 *   • Date-ranged (defaults to last 12 months — common compliance window).
 *   • All assembly happens server-side via Cloudflare Browser Rendering
 *     (lib/pdf/render.ts); client just fetches the PDF and triggers a
 *     download.
 */

import { useState } from "react";
import { toast } from "sonner";
import { logger } from "@/lib/log";

const log = logger.child({ module: "components.coach.compliance-export" });

interface Props {
  clientId:   string;
  clientName: string;
}

export default function ComplianceExportButton({ clientId, clientName }: Props) {
  const [generating, setGenerating] = useState(false);

  async function generate() {
    setGenerating(true);
    try {
      const end   = new Date();
      const start = new Date(end);
      start.setFullYear(start.getFullYear() - 1);
      const rangeStart = start.toISOString().slice(0, 10);
      const rangeEnd   = end.toISOString().slice(0, 10);

      const r = await fetch(
        `/api/coach/clients/${clientId}/compliance-export?start=${rangeStart}&end=${rangeEnd}`,
        { cache: "no-store" },
      );
      if (!r.ok) {
        toast.error(r.status === 404 ? "Not authorized" : "Could not generate PDF");
        return;
      }

      const blob = await r.blob();
      const safeName = clientName.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "client";
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `compliance-${safeName}-${rangeStart}-to-${rangeEnd}.pdf`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      toast.success("Compliance export saved");
    } catch (err) {
      log.error("compliance_export_failed", { err });
      toast.error("Export failed");
    } finally {
      setGenerating(false);
    }
  }

  return (
    <button
      type="button"
      onClick={generate}
      disabled={generating}
      title="Download a PDF of session notes + access log for your compliance file (last 12 months)"
      className="text-xs font-semibold text-brand-green dark:text-emerald-400 hover:underline disabled:opacity-50 min-h-[32px] px-2"
    >
      {generating ? "Generating…" : "Compliance export ↓"}
    </button>
  );
}
