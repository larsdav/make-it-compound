"use client";

import { useState, useRef, useEffect, useCallback } from "react";
import CsvImport from "./CsvImport";

type Category = { id: string; name: string; icon: string | null };
type AccountOption = { id: string; name: string; mask?: string | null };

interface Props {
  month: string;
  categories: Category[];
  accounts: AccountOption[];
  hasTransactions: boolean;
}

export default function ActionsMenu({ month, categories, accounts, hasTransactions }: Props) {
  const [open, setOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  const close = useCallback(() => setOpen(false), []);

  useEffect(() => {
    if (!open) return;
    function handleClick(e: MouseEvent) {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) close();
    }
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") { close(); menuRef.current?.querySelector<HTMLButtonElement>("button")?.focus(); }
    }
    document.addEventListener("mousedown", handleClick);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handleClick);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [open, close]);

  return (
    <div className="relative" ref={menuRef}>
      <button
        type="button"
        onClick={() => setOpen(v => !v)}
        aria-haspopup="true"
        aria-expanded={open}
        aria-controls="actions-menu-dropdown"
        className="flex items-center gap-1.5 px-3 py-2 bg-white dark:bg-gray-800 border border-stone-200 dark:border-gray-600 rounded-xl text-xs font-semibold text-slate-600 dark:text-slate-300 hover:border-brand-green hover:text-brand-green transition-colors"
      >
        <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-8l-4-4m0 0L8 8m4-4v12" />
        </svg>
        Import / Export
        <svg className={`w-3 h-3 transition-transform ${open ? "rotate-180" : ""}`} fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
        </svg>
      </button>

      {open && (
        <div id="actions-menu-dropdown" role="menu" aria-label="Import and export options" className="absolute right-0 top-full mt-1.5 w-52 bg-white dark:bg-gray-900 border border-stone-200 dark:border-gray-700 rounded-xl shadow-lg z-30 py-1.5 overflow-hidden">
          <p className="px-3 py-1 text-[10px] font-semibold uppercase tracking-widest text-slate-500 dark:text-slate-400">Import</p>
          <div className="px-1">
            <CsvImport categories={categories} accounts={accounts} compact />
          </div>

          <div className="my-1.5 border-t border-stone-100 dark:border-gray-800" />

          <p className="px-3 py-1 text-[10px] font-semibold uppercase tracking-widest text-slate-500 dark:text-slate-400">Export</p>
          <a
            href={`/api/transactions/export?month=${month}`}
            download
            onClick={() => setOpen(false)}
            className="flex items-center gap-2.5 w-full px-3 py-2 text-sm text-slate-600 dark:text-slate-300 hover:bg-stone-50 dark:hover:bg-gray-800 hover:text-brand-green transition-colors"
          >
            <svg className="w-4 h-4 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" />
            </svg>
            Export CSV
          </a>

          {hasTransactions ? (
            <a
              href={`/api/transactions/export-pdf?month=${month}`}
              download
              onClick={() => setOpen(false)}
              className="flex items-center gap-2.5 w-full px-3 py-2 text-sm text-slate-600 dark:text-slate-300 hover:bg-stone-50 dark:hover:bg-gray-800 hover:text-brand-green transition-colors"
            >
              <svg className="w-4 h-4 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
              </svg>
              PDF monthly report
            </a>
          ) : (
            <span
              aria-disabled="true"
              className="flex items-center gap-2.5 w-full px-3 py-2 text-sm text-slate-600 dark:text-slate-300 opacity-40 cursor-not-allowed"
            >
              <svg className="w-4 h-4 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
              </svg>
              PDF monthly report
            </span>
          )}
        </div>
      )}
    </div>
  );
}
