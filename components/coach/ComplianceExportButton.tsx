"use client";

/**
 * Coach compliance export — bundles session notes + coach access log
 * into a single PDF per client. Required by CFPs / AFCs for their
 * compliance file.
 *
 *   • Date-ranged (defaults to last 12 months — common compliance window).
 *   • Fetches data server-side via /api/coach/clients/[id]/compliance-export.
 *     Returns JSON; assembly into PDF happens client-side via jsPDF (already
 *     bundled). Keeps secrets server-side and avoids loading jsPDF on the
 *     worker.
 */

import { useState } from "react";
import { toast } from "sonner";

interface NoteEntry {
  sessionDate: string;
  createdAt:   string;
  note:        string;
}
interface AccessEntry {
  action:     string;
  createdAt:  string;
  metadata:   Record<string, unknown> | null;
}
interface ExportPayload {
  clientName:  string | null;
  coachName:   string | null;
  rangeStart:  string;
  rangeEnd:    string;
  notes:       NoteEntry[];
  accessLog:   AccessEntry[];
}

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
        toast.error(r.status === 403 ? "Not authorized" : "Could not load data");
        return;
      }
      const payload = (await r.json()) as ExportPayload;

      const { default: jsPDF } = await import("jspdf");
      const autoTable = (await import("jspdf-autotable")).default;
      const doc = new jsPDF({ orientation: "portrait", unit: "mm", format: "letter" });
      const pageW = doc.internal.pageSize.getWidth();
      const pageH = doc.internal.pageSize.getHeight();
      const margin = 15;

      // Header band
      doc.setFillColor(8, 80, 65);
      doc.roundedRect(margin, 12, pageW - margin * 2, 28, 3, 3, "F");
      doc.setTextColor(255, 255, 255);
      doc.setFontSize(8);
      doc.setFont("helvetica", "normal");
      doc.text("COMPOUND · COMPLIANCE EXPORT", margin + 5, 21);
      doc.setFontSize(15);
      doc.setFont("helvetica", "bold");
      doc.text(payload.clientName ?? clientName, margin + 5, 30);
      doc.setFontSize(9);
      doc.setFont("helvetica", "normal");
      doc.text(
        `Coach: ${payload.coachName ?? "—"}  ·  Window: ${payload.rangeStart} → ${payload.rangeEnd}`,
        margin + 5, 37,
      );

      let y = 50;
      doc.setTextColor(30, 30, 24);
      doc.setFontSize(11);
      doc.setFont("helvetica", "bold");
      doc.text("Session notes", margin, y);
      y += 4;

      if (payload.notes.length === 0) {
        doc.setFontSize(9);
        doc.setFont("helvetica", "italic");
        doc.setTextColor(120, 120, 110);
        doc.text("No session notes in this window.", margin, y + 4);
        y += 12;
      } else {
        doc.setFontSize(9);
        doc.setFont("helvetica", "normal");
        doc.setTextColor(60, 60, 50);
        for (const n of payload.notes) {
          if (y > pageH - 30) { doc.addPage(); y = margin + 5; }
          doc.setFont("helvetica", "bold");
          doc.text(n.sessionDate, margin, y);
          y += 5;
          doc.setFont("helvetica", "normal");
          const wrapped = doc.splitTextToSize(n.note, pageW - margin * 2);
          // Page-break inside long notes.
          for (const line of wrapped as string[]) {
            if (y > pageH - 20) { doc.addPage(); y = margin + 5; }
            doc.text(line, margin, y);
            y += 4.5;
          }
          y += 4;
        }
      }

      y += 6;
      if (y > pageH - 60) { doc.addPage(); y = margin + 5; }
      doc.setFontSize(11);
      doc.setFont("helvetica", "bold");
      doc.setTextColor(30, 30, 24);
      doc.text("Access log", margin, y);
      autoTable(doc, {
        startY: y + 3,
        margin: { left: margin, right: margin },
        head:   [["When", "Action", "Notes"]],
        body:   payload.accessLog.map((e) => [
          new Date(e.createdAt).toLocaleString("en-US", { timeZone: "UTC" }),
          e.action,
          e.metadata ? JSON.stringify(e.metadata) : "—",
        ]),
        theme:   "plain",
        styles:  { fontSize: 8, cellPadding: 1.5, textColor: [60, 60, 50] },
        headStyles: { fillColor: [245, 245, 240], textColor: [120, 120, 110], fontSize: 7, fontStyle: "bold" },
      });

      // Footer on each page.
      const totalPages = (doc as unknown as { getNumberOfPages: () => number }).getNumberOfPages();
      for (let p = 1; p <= totalPages; p++) {
        doc.setPage(p);
        doc.setFontSize(7);
        doc.setTextColor(150, 150, 140);
        doc.setFont("helvetica", "normal");
        doc.text(
          `Compound compliance export — page ${p} of ${totalPages} — generated ${new Date().toISOString()}`,
          pageW / 2, pageH - 8, { align: "center" },
        );
      }

      const safeName = (payload.clientName ?? clientName).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "client";
      doc.save(`compliance-${safeName}-${rangeStart}-to-${rangeEnd}.pdf`);
      toast.success("Compliance export saved");
    } catch (err) {
      console.error("[ComplianceExportButton]", err);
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
      className="text-xs font-semibold text-brand-green hover:underline disabled:opacity-50 min-h-[32px] px-2"
    >
      {generating ? "Generating…" : "Compliance export ↓"}
    </button>
  );
}
