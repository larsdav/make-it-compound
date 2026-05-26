"use client";

import { useEffect, useId, useState, useTransition } from "react";
import { toast } from "sonner";
import { upsertHolding, deleteHolding } from "@/app/(app)/actions";

type Metrics = {
  name: string | null;
  assetType: string | null;
  latestPriceCents: number | null;
  cagr10yBps: number | null;
  stdev10yBps: number | null;
  fetchStatus: "pending" | "ok" | "failed" | "disabled";
  lastRefreshedAt: string | null;
};

type Holding = {
  id: string;
  symbol: string;
  shares: number;
  costBasisCents: number | null;
  notes: string | null;
  metrics: Metrics | null;
};

type SearchHit = {
  symbol: string;
  name: string | null;
  assetType: string | null;
  latestPriceCents: number | null;
  cagr10yBps: number | null;
  stdev10yBps: number | null;
  fetchStatus: "pending" | "ok" | "failed" | "disabled";
};

function fmtCents(c: number | null | undefined): string {
  if (c == null) return "—";
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(c / 100);
}

function fmtPct(bps: number | null | undefined): string {
  if (bps == null) return "—";
  return `${(bps / 100).toFixed(2)}%`;
}

function project(
  shares: number,
  priceCents: number,
  cagrBps: number,
  stdevBps: number | null,
  years: number,
): { low: number; expected: number; high: number } {
  const principal = shares * priceCents;
  const cagr = cagrBps / 10_000;
  const stdev = (stdevBps ?? 0) / 10_000;
  return {
    expected: principal * Math.pow(1 + cagr, years),
    low:      principal * Math.pow(1 + Math.max(-0.5, cagr - stdev), years),
    high:     principal * Math.pow(1 + cagr + stdev, years),
  };
}

export function InvestmentHoldings({ accountId }: { accountId: string }) {
  const [open, setOpen] = useState(false);
  const [holdings, setHoldings] = useState<Holding[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [showAdd, setShowAdd] = useState(false);

  // Lazy load when expanded for the first time.
  useEffect(() => {
    if (!open || holdings !== null) return;
    let cancelled = false;
    void (async () => {
      setLoading(true);
      try {
        const j = await fetch(`/api/funds/holdings?account_id=${encodeURIComponent(accountId)}`).then((r) => r.json());
        if (!cancelled) setHoldings(j.holdings ?? []);
      } catch {
        if (!cancelled) setHoldings([]);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [open, accountId, holdings]);

  async function reload() {
    setLoading(true);
    try {
      const j = await fetch(`/api/funds/holdings?account_id=${encodeURIComponent(accountId)}`).then((r) => r.json());
      setHoldings(j.holdings ?? []);
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="mt-4 pt-4 border-t border-stone-200 dark:border-gray-700">
      <button
        onClick={() => setOpen((v) => !v)}
        className="group w-full flex items-center justify-between text-xs font-semibold uppercase tracking-wide text-slate-600 dark:text-slate-300 hover:text-brand-green transition-colors"
        aria-expanded={open}
      >
        <span className="flex items-center gap-2">
          <svg
            viewBox="0 0 20 20"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
            className={`h-3.5 w-3.5 text-slate-400 transition-transform duration-200 ${open ? "rotate-90" : ""}`}
          >
            <path d="M7 5l6 5-6 5" />
          </svg>
          <span>Holdings &amp; Projection</span>
          {holdings && holdings.length > 0 && (
            <span className="rounded-full bg-stone-200 dark:bg-gray-700 text-slate-600 dark:text-slate-300 text-[10px] font-semibold px-1.5 py-0.5 normal-case tracking-normal">
              {holdings.length}
            </span>
          )}
        </span>
      </button>
      {open && (
        <div className="mt-4 space-y-3">
          {loading && holdings === null && (
            <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
              <span className="h-3 w-3 rounded-full border-2 border-stone-300 border-t-brand-green animate-spin" aria-hidden="true" />
              <span>Loading holdings…</span>
            </div>
          )}
          {holdings && holdings.length === 0 && !showAdd && (
            <div className="rounded-xl border border-dashed border-stone-200 dark:border-gray-700 bg-stone-50/50 dark:bg-gray-800/40 px-4 py-5 text-center">
              <p className="text-sm font-semibold text-brand-black dark:text-white">No holdings yet</p>
              <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                Add a fund or stock to see a 10, 20, and 30-year projection.
              </p>
            </div>
          )}
          {holdings && holdings.length > 0 && (
            <ul className="space-y-2">
              {holdings.map((h) => (
                <HoldingCard
                  key={h.id}
                  holding={h}
                  accountId={accountId}
                  onDeleted={() => void reload()}
                  onSaved={() => void reload()}
                />
              ))}
            </ul>
          )}
          {showAdd ? (
            <AddHoldingForm
              accountId={accountId}
              onCancel={() => setShowAdd(false)}
              onSaved={() => {
                setShowAdd(false);
                void reload();
              }}
            />
          ) : (
            <button
              onClick={() => setShowAdd(true)}
              className="inline-flex items-center gap-1.5 text-xs font-semibold text-brand-green hover:text-brand-green/80 transition-colors"
            >
              <svg viewBox="0 0 20 20" fill="currentColor" aria-hidden="true" className="h-3.5 w-3.5">
                <path fillRule="evenodd" d="M10 4a.75.75 0 0 1 .75.75v4.5h4.5a.75.75 0 0 1 0 1.5h-4.5v4.5a.75.75 0 0 1-1.5 0v-4.5h-4.5a.75.75 0 0 1 0-1.5h4.5v-4.5A.75.75 0 0 1 10 4Z" clipRule="evenodd" />
              </svg>
              Add holding
            </button>
          )}
        </div>
      )}
    </div>
  );
}

function HoldingCard({
  holding,
  accountId,
  onDeleted,
  onSaved,
}: {
  holding: Holding;
  accountId: string;
  onDeleted: () => void;
  onSaved: () => void;
}) {
  const [pending, startTransition] = useTransition();
  const [editing, setEditing] = useState(false);
  const m = holding.metrics;
  const hasProjection =
    m?.latestPriceCents != null && m?.cagr10yBps != null && m.fetchStatus === "ok";

  const projections = hasProjection
    ? [10, 20, 30].map((y) => ({
        years: y,
        ...project(holding.shares, m!.latestPriceCents!, m!.cagr10yBps!, m?.stdev10yBps ?? null, y),
      }))
    : [];

  const currentValueCents = m?.latestPriceCents != null
    ? holding.shares * m.latestPriceCents
    : null;

  function onDelete() {
    if (!confirm(`Remove ${holding.symbol}?`)) return;
    startTransition(async () => {
      const res = await deleteHolding(holding.id);
      if (res?.error) toast.error(res.error);
      else {
        toast.success("Holding removed");
        onDeleted();
      }
    });
  }

  return (
    <li className="bg-stone-50 dark:bg-gray-800/60 rounded-xl p-3">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-sm font-bold text-brand-black dark:text-white">
            {holding.symbol}
            {m?.name && (
              <span className="ml-2 text-xs font-normal text-slate-500 dark:text-slate-400">
                {m.name}
              </span>
            )}
          </p>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            {holding.shares.toLocaleString(undefined, { maximumFractionDigits: 4 })} shares
            {currentValueCents != null && (
              <> · current value <span className="font-semibold text-brand-black dark:text-white">{fmtCents(currentValueCents)}</span></>
            )}
          </p>
          {m && (
            <p className="text-[11px] text-slate-400 dark:text-slate-500 mt-0.5">
              10y CAGR {fmtPct(m.cagr10yBps)} · vol {fmtPct(m.stdev10yBps)}
              {m.fetchStatus !== "ok" && (
                <span className="ml-2 italic">
                  {m.fetchStatus === "pending" || m.fetchStatus === "disabled"
                    ? "data fetching"
                    : "data unavailable"}
                </span>
              )}
            </p>
          )}
        </div>
        <div className="flex items-center gap-3 shrink-0">
          <button
            onClick={() => setEditing((v) => !v)}
            disabled={pending}
            className="text-xs text-brand-green hover:underline disabled:opacity-50"
            aria-label={`Edit ${holding.symbol}`}
          >
            {editing ? "Cancel" : "Edit"}
          </button>
          <button
            onClick={onDelete}
            disabled={pending}
            className="text-xs text-rose-500 hover:underline disabled:opacity-50"
            aria-label={`Remove ${holding.symbol}`}
          >
            Remove
          </button>
        </div>
      </div>

      {editing && (
        <EditHoldingForm
          holding={holding}
          accountId={accountId}
          onCancel={() => setEditing(false)}
          onSaved={() => { setEditing(false); onSaved(); }}
        />
      )}

      {hasProjection && (
        <div className="mt-3 grid grid-cols-3 gap-2">
          {projections.map((p) => (
            <div key={p.years} className="bg-white dark:bg-gray-900 rounded-lg p-2 text-center">
              <p className="text-[10px] text-slate-500 dark:text-slate-400 font-medium uppercase tracking-wide">
                {p.years}y
              </p>
              <p className="text-sm font-bold text-brand-green tabular-nums">
                {fmtCents(p.expected)}
              </p>
              <p className="text-[10px] text-slate-400 dark:text-slate-500 tabular-nums">
                {fmtCents(p.low)} – {fmtCents(p.high)}
              </p>
            </div>
          ))}
        </div>
      )}
      {!hasProjection && m?.fetchStatus === "pending" && (
        <p className="mt-2 text-[11px] text-slate-500 dark:text-slate-400 italic">
          Fund data still loading. Projection will appear once metrics arrive (usually within 24 hours).
        </p>
      )}
    </li>
  );
}

function EditHoldingForm({
  holding,
  accountId,
  onCancel,
  onSaved,
}: {
  holding: Holding;
  accountId: string;
  onCancel: () => void;
  onSaved: () => void;
}) {
  const formId = useId();
  const [shares, setShares] = useState(String(holding.shares));
  const [costBasis, setCostBasis] = useState(
    holding.costBasisCents != null ? (holding.costBasisCents / 100).toFixed(2) : "",
  );
  const [saving, setSaving] = useState(false);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!(parseFloat(shares) > 0)) {
      toast.error("Shares must be greater than zero");
      return;
    }
    setSaving(true);
    try {
      const res = await upsertHolding({
        account_id: accountId,
        symbol:     holding.symbol,
        shares,
        cost_basis: costBasis,
      });
      if (res?.error) toast.error(res.error);
      else { toast.success(`${holding.symbol} updated`); onSaved(); }
    } finally {
      setSaving(false);
    }
  }

  return (
    <form
      onSubmit={onSubmit}
      className="mt-3 bg-white dark:bg-gray-900 rounded-xl p-3 border border-stone-200 dark:border-gray-700 grid grid-cols-2 gap-3"
    >
      <div>
        <label htmlFor={`${formId}-shares`} className="block text-xs font-semibold text-slate-500 dark:text-slate-400 mb-1">
          Shares
        </label>
        <input
          id={`${formId}-shares`}
          type="text"
          inputMode="decimal"
          value={shares}
          onChange={(e) => setShares(e.target.value)}
          className="w-full px-3 py-2 border border-stone-200 dark:border-gray-600 rounded-xl text-sm bg-white dark:bg-gray-800 text-brand-black dark:text-white focus:outline-none focus:ring-2 focus:ring-brand-green"
        />
      </div>
      <div>
        <label htmlFor={`${formId}-cost`} className="block text-xs font-semibold text-slate-500 dark:text-slate-400 mb-1">
          Cost basis <span className="text-slate-400">(optional)</span>
        </label>
        <input
          id={`${formId}-cost`}
          type="text"
          inputMode="decimal"
          value={costBasis}
          onChange={(e) => setCostBasis(e.target.value)}
          placeholder="0.00"
          className="w-full px-3 py-2 border border-stone-200 dark:border-gray-600 rounded-xl text-sm bg-white dark:bg-gray-800 text-brand-black dark:text-white focus:outline-none focus:ring-2 focus:ring-brand-green"
        />
      </div>
      <div className="col-span-2 flex justify-end gap-2">
        <button
          type="button"
          onClick={onCancel}
          className="px-3 py-1.5 text-xs font-medium text-slate-500 hover:text-brand-black dark:text-slate-400 dark:hover:text-white"
        >
          Cancel
        </button>
        <button
          type="submit"
          disabled={saving}
          className="px-4 py-1.5 text-xs font-semibold bg-brand-green text-white rounded-xl hover:bg-brand-green/90 disabled:opacity-50"
        >
          {saving ? "Saving…" : "Save"}
        </button>
      </div>
    </form>
  );
}

function AddHoldingForm({
  accountId,
  onCancel,
  onSaved,
}: {
  accountId: string;
  onCancel: () => void;
  onSaved: () => void;
}) {
  const formId = useId();
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<SearchHit[]>([]);
  const [selected, setSelected] = useState<SearchHit | null>(null);
  const [shares, setShares] = useState("");
  const [costBasis, setCostBasis] = useState("");
  const [saving, setSaving] = useState(false);
  const [searching, setSearching] = useState(false);

  // Debounced search
  useEffect(() => {
    if (selected || query.trim().length < 1) return;
    let cancelled = false;
    const handle = setTimeout(() => {
      void (async () => {
        setSearching(true);
        try {
          const j = await fetch(`/api/funds/search?q=${encodeURIComponent(query)}`).then((r) => r.json());
          if (!cancelled) setResults(j.results ?? []);
        } catch {
          if (!cancelled) setResults([]);
        } finally {
          if (!cancelled) setSearching(false);
        }
      })();
    }, 300);
    return () => { cancelled = true; clearTimeout(handle); };
  }, [query, selected]);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    const symbol = selected?.symbol ?? query.trim().toUpperCase();
    if (!symbol) return;
    if (!(parseFloat(shares) > 0)) {
      toast.error("Shares must be greater than zero");
      return;
    }
    setSaving(true);
    try {
      const res = await upsertHolding({
        account_id: accountId,
        symbol,
        shares,
        cost_basis: costBasis,
      });
      if (res?.error) {
        toast.error(res.error);
      } else {
        toast.success(`${symbol} added`);
        onSaved();
      }
    } finally {
      setSaving(false);
    }
  }

  return (
    <form
      onSubmit={onSubmit}
      className="bg-white dark:bg-gray-900 rounded-xl p-3 border border-stone-200 dark:border-gray-700 space-y-3"
    >
      <div>
        <label htmlFor={`${formId}-sym`} className="block text-xs font-semibold text-slate-500 dark:text-slate-400 mb-1">
          Fund / Stock symbol
        </label>
        <div className="relative">
          <input
            id={`${formId}-sym`}
            type="text"
            value={selected ? selected.symbol : query}
            onChange={(e) => { setSelected(null); setQuery(e.target.value); }}
            placeholder="VTSAX, VOO, AAPL…"
            className="w-full px-3 py-2 border border-stone-200 dark:border-gray-600 rounded-xl text-sm bg-white dark:bg-gray-800 text-brand-black dark:text-white focus:outline-none focus:ring-2 focus:ring-brand-green"
            autoComplete="off"
          />
          {!selected && query && results.length > 0 && (
            <ul className="absolute z-10 mt-1 w-full bg-white dark:bg-gray-800 border border-stone-200 dark:border-gray-700 rounded-xl shadow-lg max-h-60 overflow-auto">
              {results.map((r) => (
                <li key={r.symbol}>
                  <button
                    type="button"
                    onClick={() => { setSelected(r); setQuery(""); }}
                    className="w-full text-left px-3 py-2 hover:bg-stone-50 dark:hover:bg-gray-700 text-sm"
                  >
                    <span className="font-semibold text-brand-black dark:text-white">{r.symbol}</span>
                    {r.name && <span className="ml-2 text-xs text-slate-500 dark:text-slate-400">{r.name}</span>}
                  </button>
                </li>
              ))}
            </ul>
          )}
          {!selected && query && !searching && results.length === 0 && query.length >= 2 && (
            <p className="text-[11px] text-slate-400 mt-1">No matches. You can still enter the symbol manually.</p>
          )}
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3">
        <div>
          <label htmlFor={`${formId}-shares`} className="block text-xs font-semibold text-slate-500 dark:text-slate-400 mb-1">
            Shares
          </label>
          <input
            id={`${formId}-shares`}
            type="text"
            inputMode="decimal"
            value={shares}
            onChange={(e) => setShares(e.target.value)}
            placeholder="100"
            className="w-full px-3 py-2 border border-stone-200 dark:border-gray-600 rounded-xl text-sm bg-white dark:bg-gray-800 text-brand-black dark:text-white focus:outline-none focus:ring-2 focus:ring-brand-green"
          />
        </div>
        <div>
          <label htmlFor={`${formId}-cost`} className="block text-xs font-semibold text-slate-500 dark:text-slate-400 mb-1">
            Cost basis <span className="text-slate-400">(optional)</span>
          </label>
          <input
            id={`${formId}-cost`}
            type="text"
            inputMode="decimal"
            value={costBasis}
            onChange={(e) => setCostBasis(e.target.value)}
            placeholder="0.00"
            className="w-full px-3 py-2 border border-stone-200 dark:border-gray-600 rounded-xl text-sm bg-white dark:bg-gray-800 text-brand-black dark:text-white focus:outline-none focus:ring-2 focus:ring-brand-green"
          />
        </div>
      </div>

      <div className="flex justify-end gap-2">
        <button
          type="button"
          onClick={onCancel}
          className="px-3 py-1.5 text-xs font-medium text-slate-500 hover:text-brand-black dark:text-slate-400 dark:hover:text-white"
        >
          Cancel
        </button>
        <button
          type="submit"
          disabled={saving}
          className="px-4 py-1.5 text-xs font-semibold bg-brand-green text-white rounded-xl hover:bg-brand-green/90 disabled:opacity-50"
        >
          {saving ? "Saving…" : "Add holding"}
        </button>
      </div>
    </form>
  );
}
