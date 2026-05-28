"use client";

import { useEffect, useId, useRef, useState } from "react";
import { projectHolding, HORIZONS } from "@/lib/projection";

type CachedHit = {
  symbol: string;
  name: string | null;
  assetType: string | null;
  latestPriceCents: number | null;
  cagr10yBps: number | null;
  stdev10yBps: number | null;
  fetchStatus: "pending" | "ok" | "failed" | "disabled";
};

type FundRowT = {
  kind: "fund";
  id: string;
  symbol: string;
  shares: string;
  metrics: CachedHit | null;
};

type LumpRowT = {
  kind: "lump";
  id: string;
  dollarsStr: string;
  cagrPctStr: string;
};

type Row = FundRowT | LumpRowT;

const DEFAULT_LUMP_CAGR_PCT = "7";

function newId() {
  return Math.random().toString(36).slice(2, 10);
}

function makeFundRow(symbol = "", shares = "", metrics: CachedHit | null = null): FundRowT {
  return { kind: "fund", id: newId(), symbol, shares, metrics };
}

function makeLumpRow(dollarsStr = "", cagrPctStr = DEFAULT_LUMP_CAGR_PCT): LumpRowT {
  return { kind: "lump", id: newId(), dollarsStr, cagrPctStr };
}

function fmtCents(c: number | null | undefined): string {
  if (c == null) return "—";
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 0,
  }).format(c / 100);
}

function fmtPct(bps: number | null | undefined): string {
  if (bps == null) return "—";
  return `${(bps / 100).toFixed(2)}%`;
}

/**
 * URL-hash encoding: rows are comma-separated.
 *   Fund row: SYM:shares
 *   Lump:    _:dollars@cagrPct
 * Example: #h=VOO:100,VTSAX:50,_:25000@7
 *
 * The hash is the only persistence — no server-side storage of anonymous
 * inputs. Round-trips a bookmarkable / shareable link without auth.
 */
function encodeRows(rows: Row[]): string {
  const parts = rows.map((r) => {
    if (r.kind === "fund") return `${r.symbol}:${r.shares}`;
    return `_:${r.dollarsStr}@${r.cagrPctStr}`;
  });
  return parts.join(",");
}

function decodeRows(hash: string): Row[] {
  if (!hash) return [];
  const out: Row[] = [];
  for (const seg of hash.split(",")) {
    const [head, tail] = seg.split(":");
    if (!head || tail == null) continue;
    if (head === "_") {
      const [dollars, cagr] = tail.split("@");
      out.push(makeLumpRow(
        (dollars ?? "").replace(/[^0-9.]/g, ""),
        (cagr ?? DEFAULT_LUMP_CAGR_PCT).replace(/[^0-9.]/g, ""),
      ));
      continue;
    }
    const symbol = head.toUpperCase().replace(/[^A-Z0-9.\-^]/g, "");
    if (!symbol) continue;
    out.push(makeFundRow(symbol, tail.replace(/[^0-9.]/g, "")));
  }
  return out;
}

export function RetirementCalculatorClient({
  popularSymbols,
}: {
  popularSymbols: string[];
}) {
  const [rows, setRows] = useState<Row[]>([]);
  const [hydrated, setHydrated] = useState(false);

  // One-shot hash hydration on mount. Can't read window.location during
  // render without SSR mismatch, so the setState-in-effect is intentional.
  useEffect(() => {
    const initial = decodeRows(window.location.hash.replace(/^#h=/, ""));
    if (initial.length > 0) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- hydration, see above
      setRows(initial);
    }
    // eslint-disable-next-line react-hooks/set-state-in-effect -- hydration, see above
    setHydrated(true);
  }, []);

  // Fetch metrics for any fund row missing them. Runs whenever rows change.
  useEffect(() => {
    if (!hydrated) return;
    const need = rows.filter((r): r is FundRowT => r.kind === "fund" && r.metrics === null && r.symbol.length > 0);
    if (need.length === 0) return;
    let cancelled = false;
    void (async () => {
      const fetched: Record<string, CachedHit | null> = {};
      for (const r of need) {
        try {
          const j = (await fetch(`/api/public/funds/search?q=${encodeURIComponent(r.symbol)}`).then((res) => res.json())) as { results?: CachedHit[] };
          const hit = (j.results ?? []).find((h) => h.symbol === r.symbol) ?? null;
          fetched[r.symbol] = hit;
        } catch {
          fetched[r.symbol] = null;
        }
      }
      if (cancelled) return;
      setRows((prev) =>
        prev.map((r) => {
          if (r.kind !== "fund" || r.metrics !== null) return r;
          const hit = fetched[r.symbol];
          if (hit === undefined) return r;
          return { ...r, metrics: hit };
        }),
      );
    })();
    return () => { cancelled = true; };
  }, [rows, hydrated]);

  // Mirror state into the URL hash so the page is shareable.
  useEffect(() => {
    if (!hydrated) return;
    const encoded = encodeRows(rows);
    const next = encoded ? `#h=${encoded}` : "";
    if (window.location.hash !== next) {
      history.replaceState(null, "", `${window.location.pathname}${next}`);
    }
  }, [rows, hydrated]);

  function addFundRow(symbol = "") {
    setRows((prev) => [...prev, makeFundRow(symbol)]);
  }

  function addLumpRow() {
    setRows((prev) => [...prev, makeLumpRow()]);
  }

  function updateRow(id: string, patch: Partial<Row>) {
    setRows((prev) =>
      prev.map((r) => {
        if (r.id !== id) return r;
        // Type-narrowed merge — patch shape always matches r.kind because
        // updateRow is called from row-specific handlers.
        return { ...r, ...patch } as Row;
      }),
    );
  }

  function removeRow(id: string) {
    setRows((prev) => prev.filter((r) => r.id !== id));
  }

  // Aggregate projection across every row that has enough data.
  const aggregate = HORIZONS.map((years) => {
    let low = 0, expected = 0, high = 0, currentValueCents = 0, missing = 0;
    for (const r of rows) {
      if (r.kind === "fund") {
        const shares = parseFloat(r.shares);
        const m = r.metrics;
        if (
          !(shares > 0) ||
          !m ||
          m.latestPriceCents == null ||
          m.cagr10yBps == null ||
          m.fetchStatus !== "ok"
        ) {
          if (shares > 0 && r.symbol) missing += 1;
          continue;
        }
        const p = projectHolding(shares, m.latestPriceCents, m.cagr10yBps, m.stdev10yBps, years);
        low += p.low; expected += p.expected; high += p.high;
        currentValueCents += shares * m.latestPriceCents;
      } else {
        const dollars = parseFloat(r.dollarsStr);
        const cagrPct = parseFloat(r.cagrPctStr);
        if (!(dollars > 0) || !(cagrPct > 0)) continue;
        const principalCents = Math.round(dollars * 100);
        // Lump rows have no historical stdev — band collapses to point estimate.
        const p = projectHolding(1, principalCents, Math.round(cagrPct * 100), null, years);
        low += p.low; expected += p.expected; high += p.high;
        currentValueCents += principalCents;
      }
    }
    return { years, low, expected, high, currentValueCents, missing };
  });

  const hasProjectableInput = aggregate[0]!.expected > 0;

  return (
    <div className="space-y-4">
      {/* Projection card always renders so the page has something above the
          fold even before the user types anything. */}
      <ProjectionCard
        aggregate={aggregate}
        empty={!hasProjectableInput}
      />

      <div className="bg-white dark:bg-gray-900 rounded-2xl shadow-sm dark:shadow-none p-5 space-y-4">
        <div className="flex items-baseline justify-between">
          <h2 className="text-sm font-bold text-brand-black dark:text-white uppercase tracking-wide">
            Your holdings
          </h2>
          {rows.length > 0 && (
            <button
              type="button"
              onClick={() => setRows([])}
              className="text-xs text-slate-500 hover:text-rose-500"
            >
              Clear all
            </button>
          )}
        </div>

        {rows.length === 0 ? (
          <div className="rounded-xl border border-dashed border-stone-200 dark:border-gray-700 px-4 py-6 text-center">
            <p className="text-sm font-semibold text-brand-black dark:text-white">Start with a fund or a dollar amount</p>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
              Pick a popular fund below, or add a lump sum to model a flat return.
            </p>
            <div className="mt-4 flex flex-wrap justify-center gap-2">
              {popularSymbols.map((s) => (
                <button
                  key={s}
                  type="button"
                  onClick={() => addFundRow(s)}
                  className="px-3 py-1.5 text-xs font-semibold bg-stone-100 dark:bg-gray-800 hover:bg-brand-green hover:text-white rounded-full transition-colors"
                >
                  + {s}
                </button>
              ))}
            </div>
            <div className="mt-4 flex justify-center gap-2">
              <button
                type="button"
                onClick={() => addFundRow()}
                className="px-4 py-2 text-xs font-semibold bg-brand-green text-white rounded-xl hover:bg-brand-green/90"
              >
                Add a fund
              </button>
              <button
                type="button"
                onClick={addLumpRow}
                className="px-4 py-2 text-xs font-semibold bg-stone-100 dark:bg-gray-800 text-brand-black dark:text-white rounded-xl hover:bg-stone-200 dark:hover:bg-gray-700"
              >
                Add a lump sum
              </button>
            </div>
          </div>
        ) : (
          <>
            <ul className="space-y-2">
              {rows.map((r) =>
                r.kind === "fund" ? (
                  <FundRow
                    key={r.id}
                    row={r}
                    onChange={(patch) => updateRow(r.id, patch)}
                    onRemove={() => removeRow(r.id)}
                  />
                ) : (
                  <LumpRow
                    key={r.id}
                    row={r}
                    onChange={(patch) => updateRow(r.id, patch)}
                    onRemove={() => removeRow(r.id)}
                  />
                ),
              )}
            </ul>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => addFundRow()}
                className="px-3 py-1.5 text-xs font-semibold text-brand-green hover:text-brand-green/80"
              >
                + Add a fund
              </button>
              <button
                type="button"
                onClick={addLumpRow}
                className="px-3 py-1.5 text-xs font-semibold text-slate-500 hover:text-brand-black dark:hover:text-white"
              >
                + Add a lump sum
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

function ProjectionCard({
  aggregate,
  empty,
}: {
  aggregate: { years: number; low: number; expected: number; high: number; currentValueCents: number; missing: number }[];
  empty: boolean;
}) {
  const totalCurrentCents = aggregate[0]?.currentValueCents ?? 0;
  const totalMissing = aggregate[0]?.missing ?? 0;

  return (
    <div className="bg-white dark:bg-gray-900 rounded-2xl shadow-sm dark:shadow-none p-5">
      <div className="flex items-baseline justify-between mb-4">
        <h2 className="text-sm font-bold text-brand-black dark:text-white uppercase tracking-wide">
          Combined projection
        </h2>
        {!empty && (
          <p className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
            Current value{" "}
            <span className="font-semibold text-brand-black dark:text-white">
              {fmtCents(totalCurrentCents)}
            </span>
          </p>
        )}
      </div>

      {empty ? (
        <p className="text-sm text-slate-500 dark:text-slate-400">
          Add a holding below to see a 10-, 20-, and 30-year projection.
        </p>
      ) : (
        <>
          <div className="grid grid-cols-3 gap-2 sm:gap-3">
            {aggregate.map((p) => (
              <div key={p.years} className="bg-stone-50 dark:bg-gray-800/60 rounded-xl p-3 sm:p-4 text-center">
                <p className="text-[10px] sm:text-xs text-slate-500 dark:text-slate-400 font-semibold uppercase tracking-wide">
                  {p.years} years
                </p>
                <p className="text-lg sm:text-2xl font-bold text-brand-green tabular-nums mt-1">
                  {fmtCents(p.expected)}
                </p>
                <p className="text-[10px] sm:text-xs text-slate-500 dark:text-slate-400 tabular-nums mt-0.5">
                  {fmtCents(p.low)} – {fmtCents(p.high)}
                </p>
              </div>
            ))}
          </div>
          {totalMissing > 0 && (
            <p className="mt-3 text-[11px] text-slate-500 dark:text-slate-400 italic">
              {totalMissing} symbol{totalMissing > 1 ? "s" : ""} not in our cache yet — sign up and we&apos;ll fetch fresh data the moment you add it as a holding.
            </p>
          )}
          <p className="mt-4 text-[11px] text-slate-400 dark:text-slate-500">
            Projection uses each fund&apos;s trailing 10-year CAGR and volatility. Assumes no new contributions,
            no withdrawals, no rebalancing, and no tax drag. Past performance is not a guarantee of future returns.
          </p>
        </>
      )}
    </div>
  );
}

function FundRow({
  row,
  onChange,
  onRemove,
}: {
  row: Extract<Row, { kind: "fund" }>;
  onChange: (patch: Partial<Extract<Row, { kind: "fund" }>>) => void;
  onRemove: () => void;
}) {
  const formId = useId();
  const [query, setQuery] = useState(row.symbol);
  const [results, setResults] = useState<CachedHit[]>([]);
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);

  // Debounced cache search as the user types.
  useEffect(() => {
    if (!open || query.trim().length < 1) {
      // Clear immediately so the closed dropdown doesn't flash stale results.
      // eslint-disable-next-line react-hooks/set-state-in-effect -- see above
      setResults([]);
      return;
    }
    let cancelled = false;
    const handle = setTimeout(() => {
      void (async () => {
        try {
          const j = (await fetch(`/api/public/funds/search?q=${encodeURIComponent(query)}`).then((r) => r.json())) as { results?: Parameters<typeof setResults>[0] };
          if (!cancelled) setResults(j.results ?? []);
        } catch {
          if (!cancelled) setResults([]);
        }
      })();
    }, 250);
    return () => { cancelled = true; clearTimeout(handle); };
  }, [query, open]);

  // Close dropdown on outside click.
  useEffect(() => {
    function onDoc(e: MouseEvent) {
      if (!containerRef.current?.contains(e.target as Node)) setOpen(false);
    }
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, []);

  function pick(hit: CachedHit) {
    onChange({ symbol: hit.symbol, metrics: hit });
    setQuery(hit.symbol);
    setOpen(false);
  }

  const m = row.metrics;
  const sharesNum = parseFloat(row.shares);
  const currentValueCents =
    sharesNum > 0 && m?.latestPriceCents != null ? sharesNum * m.latestPriceCents : null;

  return (
    <li className="bg-stone-50 dark:bg-gray-800/60 rounded-xl p-3">
      <div className="grid grid-cols-1 sm:grid-cols-[1fr_auto_auto] gap-3 items-end">
        <div ref={containerRef}>
          <label htmlFor={`${formId}-sym`} className="block text-[11px] font-semibold text-slate-500 dark:text-slate-400 mb-1">
            Symbol
          </label>
          <div className="relative">
            <input
              id={`${formId}-sym`}
              type="text"
              value={query}
              onChange={(e) => {
                const v = e.target.value.toUpperCase();
                setQuery(v);
                setOpen(true);
                onChange({ symbol: v, metrics: null });
              }}
              onFocus={() => setOpen(true)}
              placeholder="VTSAX"
              autoComplete="off"
              className="w-full px-3 py-2 border border-stone-200 dark:border-gray-600 rounded-xl text-sm bg-white dark:bg-gray-900 text-brand-black dark:text-white focus:outline-none focus:ring-2 focus:ring-brand-green"
            />
            {open && results.length > 0 && (
              <ul className="absolute z-10 mt-1 w-full bg-white dark:bg-gray-800 border border-stone-200 dark:border-gray-700 rounded-xl shadow-lg max-h-60 overflow-auto">
                {results.map((r) => (
                  <li key={r.symbol}>
                    <button
                      type="button"
                      onClick={() => pick(r)}
                      className="w-full text-left px-3 py-2 hover:bg-stone-50 dark:hover:bg-gray-700 text-sm"
                    >
                      <span className="font-semibold text-brand-black dark:text-white">{r.symbol}</span>
                      {r.name && (
                        <span className="ml-2 text-xs text-slate-500 dark:text-slate-400">{r.name}</span>
                      )}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
        <div>
          <label htmlFor={`${formId}-shares`} className="block text-[11px] font-semibold text-slate-500 dark:text-slate-400 mb-1">
            Shares
          </label>
          <input
            id={`${formId}-shares`}
            type="text"
            inputMode="decimal"
            value={row.shares}
            onChange={(e) => onChange({ shares: e.target.value.replace(/[^0-9.]/g, "") })}
            placeholder="100"
            className="w-32 px-3 py-2 border border-stone-200 dark:border-gray-600 rounded-xl text-sm bg-white dark:bg-gray-900 text-brand-black dark:text-white focus:outline-none focus:ring-2 focus:ring-brand-green"
          />
        </div>
        <button
          type="button"
          onClick={onRemove}
          className="text-xs text-rose-500 hover:underline px-2 py-2"
          aria-label={`Remove ${row.symbol || "row"}`}
        >
          Remove
        </button>
      </div>

      {row.symbol && m && (
        <p className="mt-2 text-[11px] text-slate-500 dark:text-slate-400">
          {m.name && <span className="font-medium text-brand-black dark:text-white">{m.name}</span>}
          {m.cagr10yBps != null && <> · 10y CAGR {fmtPct(m.cagr10yBps)}</>}
          {m.stdev10yBps != null && <> · vol {fmtPct(m.stdev10yBps)}</>}
          {currentValueCents != null && <> · {fmtCents(currentValueCents)}</>}
          {m.fetchStatus !== "ok" && <span className="ml-2 italic">data unavailable</span>}
        </p>
      )}
      {row.symbol && !m && (
        <p className="mt-2 text-[11px] text-slate-500 dark:text-slate-400 italic">
          {row.symbol} isn&apos;t in our cache yet. Sign up to add it.
        </p>
      )}
    </li>
  );
}

function LumpRow({
  row,
  onChange,
  onRemove,
}: {
  row: Extract<Row, { kind: "lump" }>;
  onChange: (patch: Partial<Extract<Row, { kind: "lump" }>>) => void;
  onRemove: () => void;
}) {
  const formId = useId();

  return (
    <li className="bg-stone-50 dark:bg-gray-800/60 rounded-xl p-3">
      <div className="grid grid-cols-1 sm:grid-cols-[1fr_auto_auto_auto] gap-3 items-end">
        <div>
          <label htmlFor={`${formId}-dollars`} className="block text-[11px] font-semibold text-slate-500 dark:text-slate-400 mb-1">
            Lump sum (USD)
          </label>
          <input
            id={`${formId}-dollars`}
            type="text"
            inputMode="decimal"
            value={row.dollarsStr}
            onChange={(e) => onChange({ dollarsStr: e.target.value.replace(/[^0-9.]/g, "") })}
            placeholder="25000"
            className="w-full px-3 py-2 border border-stone-200 dark:border-gray-600 rounded-xl text-sm bg-white dark:bg-gray-900 text-brand-black dark:text-white focus:outline-none focus:ring-2 focus:ring-brand-green"
          />
        </div>
        <div>
          <label htmlFor={`${formId}-cagr`} className="block text-[11px] font-semibold text-slate-500 dark:text-slate-400 mb-1">
            Expected return %
          </label>
          <input
            id={`${formId}-cagr`}
            type="text"
            inputMode="decimal"
            value={row.cagrPctStr}
            onChange={(e) => onChange({ cagrPctStr: e.target.value.replace(/[^0-9.]/g, "") })}
            placeholder={DEFAULT_LUMP_CAGR_PCT}
            className="w-24 px-3 py-2 border border-stone-200 dark:border-gray-600 rounded-xl text-sm bg-white dark:bg-gray-900 text-brand-black dark:text-white focus:outline-none focus:ring-2 focus:ring-brand-green"
          />
        </div>
        <span className="text-[11px] text-slate-400 dark:text-slate-500 hidden sm:block pb-3">
          flat
        </span>
        <button
          type="button"
          onClick={onRemove}
          className="text-xs text-rose-500 hover:underline px-2 py-2"
          aria-label="Remove lump sum"
        >
          Remove
        </button>
      </div>
    </li>
  );
}
