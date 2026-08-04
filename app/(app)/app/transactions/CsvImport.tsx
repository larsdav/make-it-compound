"use client";

import { useState, useRef, useEffect } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { importTransactions, type CsvRow } from "@/app/(app)/actions";
import { looksLikeOfx, parseOfx } from "@/lib/import/ofx";
import CategoryOptions from "@/components/app/CategoryOptions";
import { recordRecentCategory } from "@/lib/ui/category-sort";
import Select from "@/components/ui/Select";
import Button from "@/components/ui/Button";
import { toastActionError } from "@/lib/errors/stale-deployment";
import { logClientError } from "@/lib/log-client";

type Category = { id: string; name: string; icon: string | null };
type AccountOption = { id: string; name: string; mask?: string | null };

type ParsedRow = { date: string; name: string; amount: string; is_income: boolean; category_id: string };

export default function CsvImport({ categories, accounts, compact }: { categories: Category[]; accounts: AccountOption[]; compact?: boolean }) {
  const router = useRouter();
  const fileRef = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [rows, setRows] = useState<ParsedRow[]>([]);
  const [importing, setImporting] = useState(false);
  const [step, setStep] = useState<"upload" | "review">("upload");

  const [selectedAccountId, setSelectedAccountId] = useState(accounts[0]?.id ?? "");
  const dialogRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const firstFocusable = dialogRef.current?.querySelector<HTMLElement>("button, [href], input, select, textarea, [tabindex]:not([tabindex='-1'])");
    firstFocusable?.focus();

    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") { setOpen(false); setStep("upload"); triggerRef.current?.focus(); }
      if (e.key !== "Tab" || !dialogRef.current) return;
      const focusable = Array.from(dialogRef.current.querySelectorAll<HTMLElement>("button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex='-1'])"));
      if (focusable.length === 0) return;
      const first = focusable[0]!, last = focusable[focusable.length - 1]!;
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    }
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [open]);

  // Column mapping state (CSV only — OFX/QFX has fixed fields, no mapping step)
  const [dateCol, setDateCol] = useState("");
  const [nameCol, setNameCol] = useState("");
  const [amountCol, setAmountCol] = useState("");
  const [headers, setHeaders] = useState<string[]>([]);
  const [rawRows, setRawRows] = useState<Record<string, string>[]>([]);
  const [ofxRows, setOfxRows] = useState<ParsedRow[]>([]);

  async function handleFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setOfxRows([]);
    setHeaders([]);
    setRawRows([]);

    const isOfxExt = /\.(qfx|ofx)$/i.test(file.name);
    if (isOfxExt || looksLikeOfx(await file.slice(0, 512).text())) {
      const parsed = parseOfx(await file.text());
      if (parsed.length === 0) {
        toast.error("No transactions found in this file — is it a valid OFX/QFX export?");
        return;
      }
      setOfxRows(parsed.map(r => ({ ...r, category_id: "" })));
      return;
    }

    const Papa = (await import("papaparse")).default;
    Papa.parse(file, {
      header: true,
      skipEmptyLines: true,
      complete: (result) => {
        const hdrs = result.meta.fields ?? [];
        setHeaders(hdrs);
        setRawRows(result.data as Record<string, string>[]);
        // Auto-detect columns
        const lower = hdrs.map(h => h.toLowerCase());
        setDateCol(hdrs[lower.findIndex(h => h.includes("date"))] ?? "");
        setNameCol(hdrs[lower.findIndex(h => h.includes("descr") || h.includes("name") || h.includes("merchant") || h.includes("payee"))] ?? "");
        setAmountCol(hdrs[lower.findIndex(h => h.includes("amount") || h.includes("debit") || h.includes("credit"))] ?? "");
      },
    });
  }

  function buildRows() {
    const parsed: ParsedRow[] = [];
    for (const r of rawRows) {
      const rawDate = r[dateCol]?.trim() ?? "";
      const rawName = r[nameCol]?.trim() ?? "";
      const rawAmount = r[amountCol]?.trim().replace(/[$,()]/g, "") ?? "";

      // Normalize date to YYYY-MM-DD
      let date = rawDate;
      if (/^\d{1,2}\/\d{1,2}\/\d{4}$/.test(rawDate)) {
        const [m, d, y] = rawDate.split("/") as [string, string, string];
        date = `${y}-${m.padStart(2, "0")}-${d.padStart(2, "0")}`;
      } else if (/^\d{1,2}-\d{1,2}-\d{4}$/.test(rawDate)) {
        const [m, d, y] = rawDate.split("-") as [string, string, string];
        date = `${y}-${m.padStart(2, "0")}-${d.padStart(2, "0")}`;
      }

      const amount = Math.abs(parseFloat(rawAmount) || 0).toFixed(2);
      const is_income = parseFloat(rawAmount) < 0;

      if (!date || !rawName || !amount || amount === "0.00") continue;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;

      parsed.push({ date, name: rawName, amount, is_income, category_id: "" });
    }
    return parsed;
  }

  function handleReview() {
    if (!selectedAccountId) { toast.error("Please select an account"); return; }
    if (ofxRows.length > 0) {
      setRows(ofxRows);
      setStep("review");
      return;
    }
    if (!dateCol || !nameCol || !amountCol) { toast.error("Please map all required columns"); return; }
    const parsed = buildRows();
    if (parsed.length === 0) { toast.error("No valid rows found — check column mapping and date format"); return; }
    setRows(parsed);
    setStep("review");
  }

  async function handleImport() {
    setImporting(true);
    const validRows: CsvRow[] = rows.map(r => ({
      date: r.date,
      name: r.name,
      amount: r.amount,
      is_income: r.is_income,
      account_id: selectedAccountId,
      category_id: r.category_id || undefined,
    }));
    let result: Awaited<ReturnType<typeof importTransactions>>;
    try {
      result = await importTransactions(validRows);
    } catch (err) {
      // Parsed rows stay in state, so the user re-imports without re-uploading.
      setImporting(false);
      logClientError("transactions.csv_import_failed", err, { module: "app.csv-import", rows: validRows.length });
      toastActionError(err, "Couldn't import the file. Check your connection and try again — your parsed rows are still here.");
      return;
    }
    setImporting(false);
    if ("error" in result && result.error) { toast.error(result.error); return; }
    toast.success(`Imported ${(result as { imported: number }).imported} transaction${(result as { imported: number }).imported !== 1 ? "s" : ""}`);
    setOpen(false);
    setStep("upload");
    setRows([]);
    setRawRows([]);
    setHeaders([]);
    setOfxRows([]);
    if (fileRef.current) fileRef.current.value = "";
    router.refresh();
  }

  if (!open) {
    if (compact) {
      return (
        <button
          ref={triggerRef}
          onClick={() => setOpen(true)}
          aria-haspopup="dialog"
          className="flex items-center gap-2.5 w-full px-3 py-2 text-sm text-gray-600 dark:text-ink-50/80 hover:bg-stone-50 dark:hover:bg-ink-750 hover:text-brand-green transition-colors rounded-lg"
        >
          <svg className="w-4 h-4 shrink-0" aria-hidden="true" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-8l-4-4m0 0L8 8m4-4v12" />
          </svg>
          Import CSV / OFX
        </button>
      );
    }
    return (
      <button
        ref={triggerRef}
        onClick={() => setOpen(true)}
        aria-haspopup="dialog"
        className="flex items-center gap-1.5 px-3 py-2 border border-stone-200 dark:border-white/5 rounded-xl text-xs font-semibold text-gray-600 dark:text-ink-50/80 hover:border-brand-green hover:text-brand-green bg-white dark:bg-ink-750 transition-colors"
      >
        <svg className="w-3.5 h-3.5" aria-hidden="true" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-8l-4-4m0 0L8 8m4-4v12" />
        </svg>
        Import CSV / OFX
      </button>
    );
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm p-4">
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="csv-dialog-title"
        className="bg-white dark:bg-ink-800 rounded-2xl shadow-xl w-full max-w-2xl max-h-[90vh] flex flex-col"
      >
        <div className="flex items-center justify-between px-6 py-4 border-b border-stone-100 dark:border-white/8 shrink-0">
          <h2 id="csv-dialog-title" className="text-base font-bold text-brand-black dark:text-ink-50">
            {step === "upload" ? "Import transactions" : `Review ${rows.length} transactions`}
          </h2>
          <button onClick={() => { setOpen(false); setStep("upload"); triggerRef.current?.focus(); }} aria-label="Close import dialog" className="p-2 rounded-lg text-gray-400 hover:bg-stone-100 dark:hover:bg-ink-750 transition-colors min-w-[44px] min-h-[44px] flex items-center justify-center">
            <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" /></svg>
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-6 space-y-5">
          {step === "upload" ? (
            <>
              <div className="mb-4">
                <Select
                  id="csv-account"
                  label="Account *"
                  value={selectedAccountId}
                  onChange={e => setSelectedAccountId(e.target.value)}
                >
                  <option value="">Select account…</option>
                  {accounts.map(a => (
                    <option key={a.id} value={a.id}>
                      {a.name}{a.mask ? ` ····${a.mask}` : ""}
                    </option>
                  ))}
                </Select>
              </div>
              <div>
                <label htmlFor="csv-file" className="block text-xs font-semibold text-gray-500 dark:text-ink-50/65 mb-2">CSV, QFX, or OFX file</label>
                <input id="csv-file" ref={fileRef} type="file" accept=".csv,.qfx,.ofx" onChange={handleFile}
                  className="block w-full text-sm text-gray-600 dark:text-ink-50/80 file:mr-3 file:py-1.5 file:px-3 file:rounded-lg file:border file:border-stone-200 dark:file:border-white/5 file:text-xs file:font-semibold file:bg-stone-50 dark:file:bg-ink-750 file:text-brand-black dark:file:text-ink-50 hover:file:border-brand-green cursor-pointer" />
                <p className="text-xs text-gray-400 mt-1">Accepts standard bank export files. For CSV, negative amounts = income; QFX/OFX use the bank&apos;s own signs.</p>
              </div>

              {ofxRows.length > 0 && (
                <p className="text-xs font-semibold text-gray-500 dark:text-ink-50/65 uppercase tracking-widest">
                  {ofxRows.length} transaction{ofxRows.length !== 1 ? "s" : ""} detected — no column mapping needed
                </p>
              )}

              {headers.length > 0 && (
                <div className="space-y-3">
                  <p className="text-xs font-semibold text-gray-500 dark:text-ink-50/65 uppercase tracking-widest">Map columns ({rawRows.length} rows detected)</p>
                  {[
                    { label: "Date Column", id: "csv-date-col", value: dateCol, set: setDateCol },
                    { label: "Description/Merchant Column", id: "csv-name-col", value: nameCol, set: setNameCol },
                    { label: "Amount Column", id: "csv-amount-col", value: amountCol, set: setAmountCol },
                  ].map(({ label, id, value, set }) => (
                    <div key={label} className="flex flex-col sm:flex-row sm:items-center gap-1.5 sm:gap-3">
                      <label htmlFor={id} className="text-sm text-gray-600 dark:text-ink-50/80 sm:w-52 sm:shrink-0">{label}</label>
                      <select id={id} value={value} onChange={e => set(e.target.value)}
                        className="w-full sm:flex-1 px-3 py-2 border border-stone-200 dark:border-white/5 rounded-xl text-sm bg-white dark:bg-ink-750 text-brand-black dark:text-ink-50 focus:outline-none focus:ring-2 focus:ring-brand-green">
                        <option value="">Select…</option>
                        {headers.map(h => <option key={h} value={h}>{h}</option>)}
                      </select>
                    </div>
                  ))}
                </div>
              )}
            </>
          ) : (
            <div className="space-y-3">
              <p className="text-xs text-gray-500 dark:text-ink-50/65">Optionally assign categories. Rules will auto-apply on import.</p>
              <div className="divide-y divide-stone-100 dark:divide-white/8 rounded-xl border border-stone-100 dark:border-white/8 overflow-hidden max-h-80 overflow-y-auto">
                {rows.map((row, i) => (
                  <div key={i} className="flex items-center gap-3 px-4 py-2.5">
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-medium text-brand-black dark:text-ink-50 truncate">{row.name}</p>
                      <p className="text-xs text-gray-400">{row.date}</p>
                    </div>
                    <p className={`text-sm font-semibold shrink-0 ${row.is_income ? "text-brand-green" : "text-brand-black dark:text-ink-50"}`}>
                      {row.is_income ? "+" : ""}${row.amount}
                    </p>
                    <select
                      aria-label={`Category for ${row.name}`}
                      value={row.category_id}
                      onChange={e => { const v = e.target.value; setRows(prev => prev.map((r, j) => j === i ? { ...r, category_id: v } : r)); if (v) recordRecentCategory(v); }}
                      className="text-xs px-2 py-1 border border-stone-200 dark:border-white/5 rounded-lg bg-white dark:bg-ink-750 text-gray-600 dark:text-ink-50/80 focus:outline-none focus:ring-1 focus:ring-brand-green"
                    >
                      <option value="">Auto</option>
                      <CategoryOptions categories={categories.filter(() => !row.is_income)} />
                    </select>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        <div className="flex items-center justify-between px-6 py-4 border-t border-stone-100 dark:border-white/8 shrink-0">
          <button onClick={() => step === "review" ? setStep("upload") : (setOpen(false), triggerRef.current?.focus())}
            className="px-4 py-2 text-sm text-gray-500 hover:text-brand-black dark:hover:text-ink-50 rounded-xl hover:bg-stone-100 dark:hover:bg-ink-750 transition-colors">
            {step === "review" ? "← Back" : "Cancel"}
          </button>
          {step === "upload" ? (
            <Button variant="primary" size="sm" onClick={handleReview} disabled={!headers.length && !ofxRows.length}>
              Review {ofxRows.length > 0 ? `${ofxRows.length} rows` : rawRows.length > 0 ? `${rawRows.length} rows` : ""}
            </Button>
          ) : (
            <Button variant="primary" size="sm" onClick={handleImport} loading={importing} disabled={rows.length === 0}>
              {importing ? "Importing…" : `Import ${rows.length} transactions`}
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}
