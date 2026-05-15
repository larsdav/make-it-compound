"use client";

import { useState } from "react";
import { toast } from "sonner";

type ReportData = {
  month: string;
  netWorth: number;
  totalAssets: number;
  totalDebt: number;
  totalIncome: number;
  totalSpent: number;
  totalBudgeted: number;
  savingsRate: number | null;
  topCategories: { name: string; icon: string; total: number }[];
  cashFlow: { month: string; income: number; expense: number; net: number }[];
};

function fmt(cents: number) {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 }).format(cents / 100);
}

export default function MonthlyReportButton({ data }: { data: ReportData }) {
  const [generating, setGenerating] = useState(false);

  async function generatePDF() {
    setGenerating(true);
    try {
      const { default: jsPDF } = await import("jspdf");
      const autoTable = (await import("jspdf-autotable")).default;

      const doc = new jsPDF({ orientation: "portrait", unit: "mm", format: "a4" });
      const pageW = doc.internal.pageSize.getWidth();
      const margin = 20;

      // Header band
      doc.setFillColor(8, 80, 65); // brand-green
      doc.roundedRect(margin, 15, pageW - margin * 2, 40, 3, 3, "F");

      doc.setTextColor(255, 255, 255);
      doc.setFontSize(9);
      doc.setFont("helvetica", "normal");
      doc.text("MAKE IT COMPOUND · FINANCIAL SUMMARY", margin + 6, 26);

      doc.setFontSize(22);
      doc.setFont("helvetica", "bold");
      doc.text(data.month, margin + 6, 38);

      doc.setFontSize(10);
      doc.setFont("helvetica", "normal");
      doc.text(`Net Worth: ${fmt(data.netWorth)}`, margin + 6, 48);

      // Summary stats row
      doc.setTextColor(30, 30, 24);
      doc.setFontSize(8);
      doc.setFont("helvetica", "bold");
      const stats = [
        { label: "Assets", value: fmt(data.totalAssets) },
        { label: "Debt", value: fmt(data.totalDebt) },
        { label: "Income", value: fmt(data.totalIncome) },
        { label: "Spent", value: fmt(data.totalSpent) },
        { label: "Savings Rate", value: data.savingsRate !== null ? `${data.savingsRate}%` : "—" },
      ];
      const colW = (pageW - margin * 2) / stats.length;
      stats.forEach((s, i) => {
        const x = margin + i * colW + colW / 2;
        doc.setFont("helvetica", "normal");
        doc.setTextColor(100, 116, 139);
        doc.text(s.label, x, 67, { align: "center" });
        doc.setFont("helvetica", "bold");
        doc.setTextColor(30, 30, 24);
        doc.text(s.value, x, 73, { align: "center" });
      });

      // Budget bar
      if (data.totalBudgeted > 0) {
        doc.setFont("helvetica", "normal");
        doc.setFontSize(8);
        doc.setTextColor(100, 116, 139);
        doc.text("BUDGET PROGRESS", margin, 84);

        const barY = 87;
        const barH = 4;
        const barW = pageW - margin * 2;
        doc.setFillColor(229, 231, 235);
        doc.roundedRect(margin, barY, barW, barH, 1, 1, "F");
        const pct = Math.min(data.totalSpent / data.totalBudgeted, 1);
        if (data.totalSpent > data.totalBudgeted) { doc.setFillColor(239, 68, 68); } else { doc.setFillColor(8, 80, 65); }
        doc.roundedRect(margin, barY, barW * pct, barH, 1, 1, "F");

        doc.setFontSize(7);
        doc.setTextColor(100, 116, 139);
        doc.text(`${fmt(data.totalSpent)} spent of ${fmt(data.totalBudgeted)} budgeted`, pageW - margin, 95, { align: "right" });
      }

      // Top categories table
      if (data.topCategories.length > 0) {
        doc.setFontSize(8);
        doc.setFont("helvetica", "bold");
        doc.setTextColor(100, 116, 139);
        doc.text("TOP SPENDING CATEGORIES", margin, 103);

        autoTable(doc, {
          startY: 106,
          head: [["Category", "Amount", "% of Total"]],
          body: data.topCategories.map(c => {
            const totalSpend = data.topCategories.reduce((s, x) => s + x.total, 0);
            return [c.name, fmt(c.total), totalSpend > 0 ? `${Math.round((c.total / totalSpend) * 100)}%` : "—"];
          }),
          margin: { left: margin, right: margin },
          headStyles: { fillColor: [8, 80, 65], textColor: 255, fontSize: 8 },
          bodyStyles: { fontSize: 8 },
          alternateRowStyles: { fillColor: [249, 248, 244] },
          columnStyles: { 1: { halign: "right" }, 2: { halign: "right" } },
        });
      }

      // Cash flow table
      const afterCats = (doc as unknown as { lastAutoTable?: { finalY?: number } }).lastAutoTable?.finalY ?? 170;
      if (afterCats < 220) {
        doc.setFontSize(8);
        doc.setFont("helvetica", "bold");
        doc.setTextColor(100, 116, 139);
        doc.text("CASH FLOW · LAST 6 MONTHS", margin, afterCats + 10);

        autoTable(doc, {
          startY: afterCats + 13,
          head: [["Month", "Income", "Expenses", "Net"]],
          body: data.cashFlow.map(m => [m.month, fmt(m.income), fmt(m.expense), fmt(m.net)]),
          margin: { left: margin, right: margin },
          headStyles: { fillColor: [8, 80, 65], textColor: 255, fontSize: 8 },
          bodyStyles: { fontSize: 8 },
          alternateRowStyles: { fillColor: [249, 248, 244] },
          columnStyles: { 1: { halign: "right" }, 2: { halign: "right" }, 3: { halign: "right" } },
        });
      }

      // Footer
      const pageCount = (doc.internal as unknown as { getNumberOfPages: () => number }).getNumberOfPages();
      for (let i = 1; i <= pageCount; i++) {
        doc.setPage(i);
        doc.setFontSize(7);
        doc.setTextColor(156, 163, 175);
        doc.text("Make It Compound · makeitcompound.com", margin, doc.internal.pageSize.getHeight() - 10);
        doc.text(`Page ${i} of ${pageCount}`, pageW - margin, doc.internal.pageSize.getHeight() - 10, { align: "right" });
      }

      doc.save(`make-it-compound-${data.month.replace(/\s/g, "-").toLowerCase()}.pdf`);
      toast.success("Report downloaded");
    } catch (err) {
      toast.error("Failed to generate report");
      console.error(err);
    } finally {
      setGenerating(false);
    }
  }

  return (
    <button
      onClick={generatePDF}
      disabled={generating}
      className="flex items-center gap-2 px-4 py-2 bg-white dark:bg-gray-800 border border-stone-200 dark:border-gray-600 rounded-xl text-sm font-semibold text-brand-black dark:text-white hover:border-brand-green hover:text-brand-green transition-colors disabled:opacity-50"
    >
      <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 10v6m0 0l-3-3m3 3l3-3m2 8H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
      </svg>
      {generating ? "Generating…" : "Download PDF report"}
    </button>
  );
}
