"use client";

/**
 * OmniSearch — the portal's single "search or ask anything" entry point
 * (2026-07-14). Cmd/Ctrl+K (or the utility-bar button) opens a palette:
 *
 *   • typed text ≥3 chars → two primary actions, ordered by intent shape:
 *     question-form ("how/what/why…?…") ranks "Ask Compound" first,
 *     otherwise "Search transactions" leads. Both are pure NAVIGATION
 *     (/app/ask?q= prefills the draft; /app/transactions?q= prefills smart
 *     search) — the palette itself never calls a model.
 *   • always: fuzzy quick-links to portal pages (label/keyword match).
 *
 * Desktop-only mount (`hidden lg:flex` trigger) — mobile portal navigation
 * is the bottom bar and the transactions screen has its own search.
 * Brand tokens only; dark: variants on the INK scale.
 */

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";

interface QuickLink {
  label: string;
  href: string;
  keywords: string;
}

const QUICK_LINKS: QuickLink[] = [
  { label: "Budget",        href: "/app/budget",        keywords: "budget envelopes buckets categories spending plan" },
  { label: "Transactions",  href: "/app/transactions",  keywords: "transactions purchases charges history search" },
  // Goals + debts share one page; net worth lives on Accounts — labels
  // reflect the destination so the palette never links to a 404 (routes
  // audited against app/(app)/app/* 2026-07-14).
  { label: "Goals & debts", href: "/app/goals",         keywords: "goals savings targets debt payoff avalanche snowball loans" },
  { label: "Bills",         href: "/app/bills",         keywords: "bills recurring due" },
  { label: "Subscriptions", href: "/app/subscriptions", keywords: "subscriptions recurring streaming cancel" },
  { label: "Accounts & net worth", href: "/app/accounts", keywords: "accounts banks balances connect plaid net worth assets investments property home" },
  { label: "Reports",       href: "/app/reports",       keywords: "reports monthly pdf export" },
  { label: "Analytics",     href: "/app/analytics",     keywords: "analytics charts trends cash flow" },
  { label: "Forecast",      href: "/app/forecast",      keywords: "forecast upcoming cash flow projection" },
  { label: "Progress",      href: "/app/progress",      keywords: "progress streaks badges health score" },
  { label: "Retirement",    href: "/app/retirement",    keywords: "retirement 401k ira investing projections" },
  { label: "Taxes",         href: "/app/taxes",         keywords: "taxes tax summary export csv" },
  { label: "HSA Vault",     href: "/app/hsa",           keywords: "hsa health savings account medical reimbursement receipts" },
  { label: "FIRE Plan",     href: "/app/plan",          keywords: "fire plan financial independence retire early work optional what if waterfall contributions" },
  { label: "Ask Compound",  href: "/app/ask",           keywords: "ask ai question insights" },
  { label: "Settings",      href: "/app/settings",      keywords: "settings profile security billing notifications" },
];

const QUESTION_RE = /^(how|what|why|when|where|which|who|am|is|are|do|does|did|can|could|should|will)\b|\?\s*$/i;

export default function OmniSearch() {
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setOpen((v) => !v);
      }
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="hidden lg:flex items-center gap-2 rounded-full border border-stone-200 bg-white/70 px-3.5 py-1.5 text-sm text-gray-500 hover:border-brand-green/40 hover:text-brand-black transition-colors dark:border-white/8 dark:bg-ink-800 dark:text-ink-300 dark:hover:text-ink-50"
        aria-label="Search or ask anything (Cmd+K)"
      >
        <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden>
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-4.35-4.35M17 10.5a6.5 6.5 0 11-13 0 6.5 6.5 0 0113 0z" />
        </svg>
        <span>Search or ask</span>
        <kbd className="rounded border border-stone-200 px-1.5 py-0.5 text-[10px] font-semibold text-gray-400 dark:border-white/8 dark:text-ink-300">⌘K</kbd>
      </button>

      {open && <Palette onClose={() => setOpen(false)} />}
    </>
  );
}

// Query/selection state lives here, below the `open` conditional, so every
// open mounts a fresh palette — don't lift it into OmniSearch or the reset
// (and the no-setState-in-effect lint contract) breaks.
function Palette({ onClose }: { onClose: () => void }) {
  const [q, setQ] = useState("");
  const [active, setActive] = useState(0);
  const router = useRouter();

  const query = q.trim();
  const isQuestion = QUESTION_RE.test(query);
  const primary = query.length >= 3
    ? (isQuestion
        ? [
            { label: `Ask Compound: “${query}”`, href: `/app/ask?q=${encodeURIComponent(query)}` },
            { label: `Search transactions for “${query}”`, href: `/app/transactions?q=${encodeURIComponent(query)}` },
          ]
        : [
            { label: `Search transactions for “${query}”`, href: `/app/transactions?q=${encodeURIComponent(query)}` },
            { label: `Ask Compound: “${query}”`, href: `/app/ask?q=${encodeURIComponent(query)}` },
          ])
    : [];
  const lower = query.toLowerCase();
  const links = query.length === 0
    ? QUICK_LINKS.slice(0, 6)
    : QUICK_LINKS.filter((l) => l.label.toLowerCase().includes(lower) || l.keywords.includes(lower)).slice(0, 5);
  const rows = [...primary.map((p) => ({ ...p, kind: "action" as const })), ...links.map((l) => ({ label: l.label, href: l.href, kind: "link" as const }))];

  const go = useCallback((href: string) => {
    onClose();
    router.push(href);
  }, [onClose, router]);

  return (
    <div
      className="fixed inset-0 z-[60] flex items-start justify-center bg-black/30 pt-[15vh] backdrop-blur-[2px]"
      onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}
      role="dialog"
      aria-modal
      aria-label="Search or ask anything"
    >
      <div className="w-full max-w-lg rounded-2xl bg-white shadow-xl border border-stone-100 overflow-hidden dark:bg-ink-800 dark:border-white/8">
        <input
          autoFocus
          value={q}
          onChange={(e) => { setQ(e.target.value); setActive(0); }}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") { e.preventDefault(); setActive((a) => Math.min(a + 1, rows.length - 1)); }
            if (e.key === "ArrowUp") { e.preventDefault(); setActive((a) => Math.max(a - 1, 0)); }
            if (e.key === "Enter" && rows[active]) { e.preventDefault(); go(rows[active]!.href); }
          }}
          placeholder='Search transactions, ask a question, or jump to a page…'
          className="w-full px-5 py-4 text-brand-black placeholder:text-gray-400 bg-transparent outline-none border-b border-stone-100 dark:text-ink-50 dark:border-white/5"
        />
        <ul className="max-h-80 overflow-y-auto py-2">
          {rows.length === 0 && (
            <li className="px-5 py-3 text-sm text-gray-500 dark:text-ink-300">Keep typing…</li>
          )}
          {rows.map((r, i) => (
            <li key={`${r.kind}-${r.href}`}>
              <button
                type="button"
                onMouseEnter={() => setActive(i)}
                onClick={() => go(r.href)}
                className={`w-full text-left px-5 py-2.5 text-sm flex items-center gap-3 transition-colors ${
                  i === active
                    ? "bg-brand-cream text-brand-black dark:bg-ink-750 dark:text-ink-50"
                    : "text-gray-600 dark:text-ink-300"
                }`}
              >
                {r.kind === "action" ? (
                  <svg className="w-4 h-4 shrink-0 text-brand-green" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden>
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 7l5 5-5 5M6 12h12" />
                  </svg>
                ) : (
                  <svg className="w-4 h-4 shrink-0 text-gray-400 dark:text-ink-300" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden>
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
                  </svg>
                )}
                <span className="truncate">{r.label}</span>
              </button>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
