"use client";

/**
 * One-page client financial snapshot PDF.
 *
 * Used by coaches at the top of /coach/clients/[id] to print or hand off
 * during a session. All data is rendered server-side and passed in via
 * props; the button only does layout + PDF assembly.
 *
 * jsPDF + autotable are lazy-imported on click so the dep doesn't bloat
 * the coach page's initial JS bundle.
 */

import { useState } from "react";
import { toast } from "sonner";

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

interface Props {
  clientName:    string;
  totalAssets:   number;
  totalDebt:     number;
  totalBudgeted: number;
  accounts:      AccountRow[];
  goals:         GoalRow[];
}

function fmt(cents: number) {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 }).format(cents / 100);
}

export default function ClientSnapshotPdfButton(props: Props) {
  const [generating, setGenerating] = useState(false);

  async function generate() {
    setGenerating(true);
    try {
      const { default: jsPDF } = await import("jspdf");
      const autoTable = (await import("jspdf-autotable")).default;

      const doc = new jsPDF({ orientation: "portrait", unit: "mm", format: "letter" });
      const pageW = doc.internal.pageSize.getWidth();
      const margin = 15;
      const today = new Date().toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" });

      // ── Header band ────────────────────────────────────────────────────
      doc.setFillColor(8, 80, 65); // brand-green
      doc.roundedRect(margin, 12, pageW - margin * 2, 32, 3, 3, "F");

      doc.setTextColor(255, 255, 255);
      doc.setFontSize(8);
      doc.setFont("helvetica", "normal");
      doc.text("COMPOUND · FINANCIAL SNAPSHOT", margin + 5, 21);

      doc.setFontSize(18);
      doc.setFont("helvetica", "bold");
      doc.text(props.clientName, margin + 5, 31);

      doc.setFontSize(9);
      doc.setFont("helvetica", "normal");
      doc.text(today, margin + 5, 39);

      const netWorth = props.totalAssets - props.totalDebt;
      doc.setFontSize(11);
      doc.setFont("helvetica", "bold");
      doc.text(`Net Worth: ${fmt(netWorth)}`, pageW - margin - 5, 39, { align: "right" });

      // ── Headline stat strip ────────────────────────────────────────────
      doc.setTextColor(30, 30, 24);
      const stats = [
        { label: "Assets",     value: fmt(props.totalAssets) },
        { label: "Debt",       value: fmt(props.totalDebt) },
        { label: "Budget/mo",  value: fmt(props.totalBudgeted) },
      ];
      const colW = (pageW - margin * 2) / stats.length;
      let y = 56;
      stats.forEach((s, i) => {
        const x = margin + colW * i;
        doc.setFillColor(245, 245, 240);
        doc.roundedRect(x, y, colW - 3, 18, 2, 2, "F");
        doc.setFontSize(7);
        doc.setTextColor(120, 120, 110);
        doc.setFont("helvetica", "bold");
        doc.text(s.label.toUpperCase(), x + 4, y + 6);
        doc.setFontSize(12);
        doc.setTextColor(30, 30, 24);
        doc.text(s.value, x + 4, y + 14);
      });

      y = 84;

      // ── Goals table ────────────────────────────────────────────────────
      if (props.goals.length > 0) {
        doc.setFontSize(11);
        doc.setFont("helvetica", "bold");
        doc.setTextColor(30, 30, 24);
        doc.text("Savings goals", margin, y);
        autoTable(doc, {
          startY: y + 3,
          margin: { left: margin, right: margin },
          head:   [["Goal", "Saved / target", "Progress", "Status"]],
          body:   props.goals.map((g) => [
            `${g.emoji ? g.emoji + " " : ""}${g.name}`,
            `${fmt(g.currentCents)} / ${fmt(g.targetCents)}`,
            `${Math.round(g.pct)}%`,
            g.pct >= 100 ? "achieved"
              : g.onTrack === false ? "off track"
              : g.onTrack === true  ? "on track"
              : "active",
          ]),
          theme:   "plain",
          styles:  { fontSize: 9, cellPadding: 2, textColor: [60, 60, 50] },
          headStyles: { fillColor: [245, 245, 240], textColor: [120, 120, 110], fontSize: 7, fontStyle: "bold" },
        });
        y = (doc as unknown as { lastAutoTable?: { finalY: number } }).lastAutoTable?.finalY ?? y + 30;
        y += 6;
      }

      // ── Accounts table ─────────────────────────────────────────────────
      if (props.accounts.length > 0) {
        doc.setFontSize(11);
        doc.setFont("helvetica", "bold");
        doc.setTextColor(30, 30, 24);
        doc.text("Accounts", margin, y);
        autoTable(doc, {
          startY: y + 3,
          margin: { left: margin, right: margin },
          head:   [["Account", "Type", "Balance"]],
          body:   props.accounts.map((a) => [a.name, a.subtype, fmt(a.balanceCents)]),
          theme:   "plain",
          styles:  { fontSize: 9, cellPadding: 2, textColor: [60, 60, 50] },
          headStyles: { fillColor: [245, 245, 240], textColor: [120, 120, 110], fontSize: 7, fontStyle: "bold" },
          columnStyles: { 2: { halign: "right" } },
        });
      }

      // ── Footer ─────────────────────────────────────────────────────────
      const pageH = doc.internal.pageSize.getHeight();
      doc.setFontSize(7);
      doc.setTextColor(150, 150, 140);
      doc.setFont("helvetica", "normal");
      doc.text(
        "Generated by Compound — makeitcompound.com · Read-only data shared by the client with their coach.",
        pageW / 2,
        pageH - 8,
        { align: "center" },
      );

      const safeName = props.clientName.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "client";
      const dateStamp = new Date().toISOString().slice(0, 10);
      doc.save(`snapshot-${safeName}-${dateStamp}.pdf`);
      toast.success("Snapshot saved");
    } catch (err) {
      console.error("[ClientSnapshotPdfButton] generate failed:", err);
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
      className="inline-flex items-center justify-center gap-1.5 self-start sm:self-auto px-4 py-2 rounded-lg border-2 border-brand-green text-brand-green text-xs sm:text-sm font-semibold hover:bg-brand-green/5 disabled:opacity-50 min-h-[40px]"
    >
      <span aria-hidden="true">📄</span>
      {generating ? "Generating…" : "Download snapshot PDF"}
    </button>
  );
}
