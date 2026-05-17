"use client";

import { useState } from "react";

interface Transaction {
  date: string;
  name: string;
  merchant_name: string | null;
  amount_cents: number;
  categories: { name: string } | null;
  accounts: { name: string; mask: string | null } | null;
}

interface Props {
  month: string; // "2026-05"
  transactions: Transaction[];
  totalIncome: number;
  totalSpend: number;
}

function fmt(cents: number) {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(cents / 100);
}

export default function PdfExport({ month, transactions, totalIncome, totalSpend }: Props) {
  const [generating, setGenerating] = useState(false);

  async function generate() {
    setGenerating(true);
    try {
      const { default: jsPDF } = await import("jspdf");
      const { default: autoTable } = await import("jspdf-autotable");

      const doc = new jsPDF({ orientation: "portrait", unit: "mm", format: "a4" });
      const [year, mon] = month.split("-").map(Number) as [number, number];
      const monthLabel = new Date(year, mon - 1, 1).toLocaleDateString("en-US", { month: "long", year: "numeric" });

      // Header
      doc.setFontSize(20);
      doc.setTextColor(8, 80, 65); // brand-green
      doc.text("Make It Compound", 14, 18);
      doc.setFontSize(12);
      doc.setTextColor(60, 60, 60);
      doc.text(`Monthly Report · ${monthLabel}`, 14, 26);

      // Summary box
      doc.setFontSize(10);
      doc.setTextColor(100, 100, 100);
      doc.text(`Income: ${fmt(totalIncome)}`, 14, 36);
      doc.text(`Expenses: ${fmt(totalSpend)}`, 60, 36);
      doc.text(`Net: ${fmt(totalIncome - totalSpend)}`, 106, 36);
      doc.text(`Generated: ${new Date().toLocaleDateString()}`, 152, 36);

      // Divider
      doc.setDrawColor(220, 220, 220);
      doc.line(14, 40, 196, 40);

      // Transaction table
      const rows = transactions.map(t => [
        t.date,
        t.merchant_name ?? t.name,
        (t.categories as { name?: string } | null)?.name ?? "Uncategorized",
        (t.accounts as { name?: string; mask?: string | null } | null)?.name ? `${(t.accounts as { name?: string; mask?: string | null }).name}${(t.accounts as { name?: string; mask?: string | null }).mask ? ` ····${(t.accounts as { name?: string; mask?: string | null }).mask}` : ""}` : "—",
        t.amount_cents < 0 ? `+${fmt(Math.abs(t.amount_cents))}` : fmt(t.amount_cents),
      ]);

      autoTable(doc, {
        startY: 44,
        head: [["Date", "Merchant", "Category", "Account", "Amount"]],
        body: rows,
        styles: { fontSize: 9, cellPadding: 2.5 },
        headStyles: { fillColor: [8, 80, 65], textColor: 255, fontStyle: "bold" },
        columnStyles: { 4: { halign: "right" } },
        alternateRowStyles: { fillColor: [248, 248, 248] },
        margin: { left: 14, right: 14 },
      });

      doc.save(`make-it-compound-${month}.pdf`);
    } finally {
      setGenerating(false);
    }
  }

  return (
    <button
      type="button"
      onClick={generate}
      disabled={generating || transactions.length === 0}
      className="flex items-center gap-1.5 px-3 py-2 bg-white dark:bg-gray-800 border border-stone-200 dark:border-gray-600 rounded-xl text-xs font-semibold text-slate-600 dark:text-slate-300 hover:border-brand-green hover:text-brand-green transition-colors disabled:opacity-50"
    >
      <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
      </svg>
      {generating ? "Generating…" : "PDF report"}
    </button>
  );
}
