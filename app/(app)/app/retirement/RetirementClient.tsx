"use client";

import Link from "next/link";
import { useEffect, useId, useState, useTransition } from "react";
import { toast } from "sonner";
import { upsertHolding, deleteHolding } from "@/app/(app)/actions";
import { projectHolding, HORIZONS } from "@/lib/projection";
import { fmtCents as fmtCentsExact, fmtCentsRound, fmtRelativeTime } from "@/lib/format";

export type HoldingMetrics = {
  name: string | null;
  latestPriceCents: number | null;
  cagr10yBps: number | null;
  stdev10yBps: number | null;
  fetchStatus: "pending" | "ok" | "failed" | "disabled";
};

export type HoldingRow = {
  id: string;
  accountId: string;
  symbol: string;
  shares: number;
  costBasisCents: number | null;
  /** Effective current price per share — Plaid institution price, else FMP cache, else null. */
  priceCents: number | null;
  /** Where `priceCents` came from, for the staleness/source hint. */
  priceSource: "plaid" | "market" | null;
  /** Effective current value — Plaid reported value, else shares × priceCents. */
  currentValueCents: number | null;
  /** When Plaid last synced this holding (null for manual holdings). */
  lastSyncedAt: string | null;
  metrics: HoldingMetrics | null;
};

export type AccountWithHoldings = {
  id: string;
  name: string;
  institutionName: string | null;
  subtype: string;
  currentBalanceCents: number;
  isPlaidConnected: boolean;
  holdings: HoldingRow[];
};

type SearchHit = {
  symbol: string;
  name: string | null;
};

function fmtCents(c: number | null | undefined): string {
  return c == null ? "—" : fmtCentsRound(c);
}

function fmtPct(bps: number | null | undefined): string {
  if (bps == null) return "—";
  return `${(bps / 100).toFixed(2)}%`;
}

export function RetirementClient({ accounts }: { accounts: AccountWithHoldings[] }) {
  const totalCurrentCents = accounts.reduce((s, a) => s + a.currentBalanceCents, 0);

  const aggregate = HORIZONS.map((years) => {
    let low = 0, expected = 0, high = 0, unprojectable = 0;
    for (const a of accounts) {
      for (const h of a.holdings) {
        const m = h.metrics;
        // Project off the effective current price (Plaid price preferred);
        // the CAGR/volatility still come from the FMP metrics cache. A
        // holding with a live price but no CAGR yet is "not yet projected"
        // but still contributes its current value to the totals above.
        if (h.priceCents != null && m?.cagr10yBps != null && m.fetchStatus === "ok") {
          const p = projectHolding(h.shares, h.priceCents, m.cagr10yBps, m.stdev10yBps, years);
          low += p.low; expected += p.expected; high += p.high;
        } else {
          unprojectable += 1;
        }
      }
    }
    return { years, low, expected, high, unprojectable };
  });

  const hasAnyHolding = accounts.some((a) => a.holdings.length > 0);

  return (
    <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-4 py-8 space-y-6">
      <div>
        <p className="text-xs font-bold text-brand-gold uppercase tracking-widest mb-1">Planning</p>
        <h1 className="text-2xl font-bold text-brand-black dark:text-ink-50">Retirement Projection</h1>
        <p className="mt-2 text-sm text-gray-600 dark:text-ink-50/80">
          We model what your investments could be worth using each fund&apos;s 10-year CAGR.
          The shaded range reflects historical volatility — actual returns will land somewhere inside that band roughly two-thirds of the time.
        </p>
      </div>

      {accounts.length === 0 ? (
        <EmptyAccountsCard />
      ) : (
        <>
          {/* Aggregate projection */}
          <section className="bg-white dark:bg-ink-800 rounded-2xl border border-stone-200/70 dark:border-white/8 shadow-sm dark:shadow-none p-5">
            <div className="flex items-baseline justify-between mb-4">
              <h2 className="text-sm font-bold text-brand-black dark:text-ink-50 uppercase tracking-wide">Combined Projection</h2>
              <p className="text-xs text-gray-500 dark:text-ink-50/65 tabular-nums">
                Current value <span className="font-semibold text-brand-black dark:text-ink-50">{fmtCents(totalCurrentCents)}</span>
              </p>
            </div>

            {hasAnyHolding ? (
              <div className="grid grid-cols-3 gap-2 sm:gap-3">
                {aggregate.map((p) => (
                  <div key={p.years} className="bg-stone-50 dark:bg-ink-750/60 rounded-xl p-3 sm:p-4 text-center">
                    <p className="text-[10px] sm:text-xs text-gray-500 dark:text-ink-50/65 font-semibold uppercase tracking-wide">
                      {p.years} years
                    </p>
                    <p className="text-lg sm:text-2xl font-bold text-brand-green tabular-nums mt-1">
                      {fmtCents(p.expected)}
                    </p>
                    <p className="text-[10px] sm:text-xs text-gray-500 dark:text-ink-50/65 tabular-nums mt-0.5">
                      {fmtCents(p.low)} – {fmtCents(p.high)}
                    </p>
                    {p.unprojectable > 0 && (
                      <p className="text-[10px] text-gray-500 dark:text-ink-50/65 italic mt-1">
                        {p.unprojectable} holding{p.unprojectable > 1 ? "s" : ""} not yet projected
                      </p>
                    )}
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-sm text-gray-500 dark:text-ink-50/65">
                Add a holding to one of your investment accounts below to see a projection.
              </p>
            )}

            <p className="mt-4 text-[11px] text-gray-500 dark:text-ink-50/65">
              Projection assumes no new contributions, no withdrawals, no rebalancing, and no tax drag.
              Past performance is not a guarantee of future returns. These projections
              are for planning purposes only and do not constitute investment advice.
              Consult a licensed financial professional before making investment decisions.
            </p>
          </section>

          {/* Per-account holdings */}
          <div className="space-y-4">
            {accounts.map((a) => (
              <AccountSection key={a.id} account={a} />
            ))}
          </div>
        </>
      )}
    </div>
  );
}

function EmptyAccountsCard() {
  return (
    <div className="bg-white dark:bg-ink-800 rounded-2xl border border-stone-200/70 dark:border-white/8 shadow-sm dark:shadow-none p-6 text-center">
      <p className="text-sm font-semibold text-brand-black dark:text-ink-50">No investment accounts yet</p>
      <p className="mt-1 text-xs text-gray-500 dark:text-ink-50/65">
        Add a 401(k), IRA, brokerage, or HSA on the accounts page to start tracking holdings.
      </p>
      <Link
        href="/app/accounts"
        className="mt-4 inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold bg-brand-green dark:bg-pine-deep text-white rounded-xl hover:bg-brand-green/90"
      >
        Go to Accounts
      </Link>
    </div>
  );
}

function AccountSection({ account }: { account: AccountWithHoldings }) {
  const [showAdd, setShowAdd] = useState(false);
  const subtypeLabel = account.subtype && account.subtype !== "other"
    ? account.subtype.toUpperCase()
    : "Investment";

  return (
    <section className="bg-white dark:bg-ink-800 rounded-2xl border border-stone-200/70 dark:border-white/8 shadow-sm dark:shadow-none p-4 sm:p-5">
      <div className="flex items-start justify-between gap-3 mb-3">
        <div className="min-w-0">
          <p className="text-sm font-bold text-brand-black dark:text-ink-50 truncate">{account.name}</p>
          <p className="text-xs text-gray-500 dark:text-ink-50/65 truncate">
            {account.institutionName ?? "Manual"} · {subtypeLabel} · {fmtCents(account.currentBalanceCents)}
          </p>
        </div>
        {account.isPlaidConnected && (
          <span
            className="shrink-0 text-[10px] font-semibold text-gray-500 dark:text-ink-50/65 bg-stone-100 dark:bg-ink-750 rounded-full px-2 py-0.5"
            title="Holdings sync automatically from your bank — manual changes will be overwritten on the next sync."
          >
            Auto-synced
          </span>
        )}
      </div>

      {account.holdings.length === 0 && !showAdd && (
        <div className="rounded-xl border border-dashed border-stone-200 dark:border-white/5 px-4 py-4 text-center">
          <p className="text-xs text-gray-500 dark:text-ink-50/65">No holdings yet</p>
        </div>
      )}

      {account.holdings.length > 0 && (
        <ul className="space-y-2">
          {account.holdings.map((h) => (
            <HoldingCard key={h.id} holding={h} isPlaidManaged={account.isPlaidConnected} />
          ))}
        </ul>
      )}

      <div className="mt-3">
        {showAdd ? (
          <AddHoldingForm
            accountId={account.id}
            onCancel={() => setShowAdd(false)}
            onSaved={() => setShowAdd(false)}
          />
        ) : (
          !account.isPlaidConnected && (
            <button
              onClick={() => setShowAdd(true)}
              className="inline-flex items-center gap-1.5 text-xs font-semibold text-brand-green hover:text-brand-green/80 transition-colors"
            >
              <svg viewBox="0 0 20 20" fill="currentColor" aria-hidden="true" className="h-3.5 w-3.5">
                <path fillRule="evenodd" d="M10 4a.75.75 0 0 1 .75.75v4.5h4.5a.75.75 0 0 1 0 1.5h-4.5v4.5a.75.75 0 0 1-1.5 0v-4.5h-4.5a.75.75 0 0 1 0-1.5h4.5v-4.5A.75.75 0 0 1 10 4Z" clipRule="evenodd" />
              </svg>
              Add holding
            </button>
          )
        )}
      </div>
    </section>
  );
}

function HoldingCard({ holding, isPlaidManaged }: { holding: HoldingRow; isPlaidManaged: boolean }) {
  const [pending, startTransition] = useTransition();
  const [editing, setEditing] = useState(false);
  const m = holding.metrics;
  const priceCents = holding.priceCents;
  const currentValueCents = holding.currentValueCents;

  function onDelete() {
    if (isPlaidManaged) return;
    if (!confirm(`Remove ${holding.symbol}?`)) return;
    startTransition(async () => {
      try {
        const res = await deleteHolding(holding.id);
        if (res?.error) toast.error(res.error);
        else toast.success("Holding removed");
      } catch {
        toast.error("Couldn't reach the server. Please try again.");
      }
    });
  }

  return (
    <li className="bg-stone-50 dark:bg-ink-750/60 rounded-xl p-3">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-sm font-bold text-brand-black dark:text-ink-50">
            {holding.symbol}
            {m?.name && (
              <span className="ml-2 text-xs font-normal text-gray-500 dark:text-ink-50/65">
                {m.name}
              </span>
            )}
          </p>
          <p className="text-xs text-gray-500 dark:text-ink-50/65">
            {holding.shares.toLocaleString(undefined, { maximumFractionDigits: 4 })} shares
            {priceCents != null && (
              <> @ <span className="tabular-nums">{fmtCentsExact(priceCents)}</span>/share</>
            )}
            {currentValueCents != null && (
              <> · <span className="font-semibold text-brand-black dark:text-ink-50 tabular-nums">{fmtCents(currentValueCents)}</span></>
            )}
          </p>
          {priceCents != null && (
            <p className="text-[11px] text-gray-400 dark:text-ink-50/50 mt-0.5">
              {holding.priceSource === "plaid"
                ? `Price from your institution${holding.lastSyncedAt ? ` · synced ${fmtRelativeTime(holding.lastSyncedAt)}` : ""}`
                : "Market price"}
            </p>
          )}
          {priceCents == null && (
            <p className="text-[11px] text-gray-400 dark:text-ink-50/50 mt-0.5 italic">
              Current price unavailable
            </p>
          )}
          {m && (m.cagr10yBps != null || m.fetchStatus !== "ok") && (
            <p className="text-[11px] text-gray-500 dark:text-ink-50/65 mt-0.5">
              10y CAGR {fmtPct(m.cagr10yBps)} · vol {fmtPct(m.stdev10yBps)}
              {m.fetchStatus !== "ok" && (
                <span className="ml-2 italic">
                  {m.fetchStatus === "pending" || m.fetchStatus === "disabled"
                    ? "growth data fetching"
                    : "growth data unavailable"}
                </span>
              )}
            </p>
          )}
        </div>
        {!isPlaidManaged && (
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
        )}
      </div>

      {editing && !isPlaidManaged && (
        <EditHoldingForm holding={holding} onDone={() => setEditing(false)} />
      )}
    </li>
  );
}

function EditHoldingForm({ holding, onDone }: { holding: HoldingRow; onDone: () => void }) {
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
        account_id: holding.accountId,
        symbol:     holding.symbol,
        shares,
        cost_basis: costBasis,
      });
      if (res?.error) toast.error(res.error);
      else { toast.success(`${holding.symbol} updated`); onDone(); }
    } finally {
      setSaving(false);
    }
  }

  return (
    <form
      onSubmit={onSubmit}
      className="mt-3 bg-white dark:bg-ink-800 rounded-xl p-3 border border-stone-200 dark:border-white/5 grid grid-cols-2 gap-3"
    >
      <div>
        <label htmlFor={`${formId}-shares`} className="block text-xs font-semibold text-gray-500 dark:text-ink-50/65 mb-1">
          Shares
        </label>
        <input
          id={`${formId}-shares`}
          type="text"
          inputMode="decimal"
          value={shares}
          onChange={(e) => setShares(e.target.value)}
          className="w-full px-3 py-2 border border-stone-200 dark:border-white/5 rounded-xl text-sm bg-white dark:bg-ink-750 text-brand-black dark:text-ink-50 focus:outline-none focus:ring-2 focus:ring-brand-green"
        />
      </div>
      <div>
        <label htmlFor={`${formId}-cost`} className="block text-xs font-semibold text-gray-500 dark:text-ink-50/65 mb-1">
          Cost basis <span className="text-gray-400">(optional)</span>
        </label>
        <input
          id={`${formId}-cost`}
          type="text"
          inputMode="decimal"
          value={costBasis}
          onChange={(e) => setCostBasis(e.target.value)}
          placeholder="0.00"
          className="w-full px-3 py-2 border border-stone-200 dark:border-white/5 rounded-xl text-sm bg-white dark:bg-ink-750 text-brand-black dark:text-ink-50 focus:outline-none focus:ring-2 focus:ring-brand-green"
        />
      </div>
      <div className="col-span-2 flex justify-end gap-2">
        <button
          type="button"
          onClick={onDone}
          className="px-3 py-1.5 text-xs font-medium text-gray-500 hover:text-brand-black dark:text-ink-50/65 dark:hover:text-ink-50"
        >
          Cancel
        </button>
        <button
          type="submit"
          disabled={saving}
          className="px-4 py-1.5 text-xs font-semibold bg-brand-green dark:bg-pine-deep text-white rounded-xl hover:bg-brand-green/90 disabled:opacity-50"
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

  useEffect(() => {
    if (selected || query.trim().length < 1) return;
    let cancelled = false;
    const handle = setTimeout(() => {
      void (async () => {
        setSearching(true);
        try {
          const j = (await fetch(`/api/funds/search?q=${encodeURIComponent(query)}`).then((r) => r.json())) as { results?: unknown[] };
          if (!cancelled) setResults((j.results ?? []) as Parameters<typeof setResults>[0]);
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
      if (res?.error) toast.error(res.error);
      else {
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
      className="bg-white dark:bg-ink-800 rounded-xl p-3 border border-stone-200 dark:border-white/5 space-y-3"
    >
      <div>
        <label htmlFor={`${formId}-sym`} className="block text-xs font-semibold text-gray-500 dark:text-ink-50/65 mb-1">
          Fund / Stock symbol
        </label>
        <div className="relative">
          <input
            id={`${formId}-sym`}
            type="text"
            value={selected ? selected.symbol : query}
            onChange={(e) => { setSelected(null); setQuery(e.target.value); }}
            placeholder="VTSAX, VOO, AAPL…"
            className="w-full px-3 py-2 border border-stone-200 dark:border-white/5 rounded-xl text-sm bg-white dark:bg-ink-750 text-brand-black dark:text-ink-50 focus:outline-none focus:ring-2 focus:ring-brand-green"
            autoComplete="off"
          />
          {!selected && query && results.length > 0 && (
            <ul className="absolute z-10 mt-1 w-full bg-white dark:bg-ink-750 border border-stone-200 dark:border-white/5 rounded-xl shadow-lg max-h-60 overflow-auto">
              {results.map((r) => (
                <li key={r.symbol}>
                  <button
                    type="button"
                    onClick={() => { setSelected(r); setQuery(""); }}
                    className="w-full text-left px-3 py-2 hover:bg-stone-50 dark:hover:bg-ink-700 text-sm"
                  >
                    <span className="font-semibold text-brand-black dark:text-ink-50">{r.symbol}</span>
                    {r.name && <span className="ml-2 text-xs text-gray-500 dark:text-ink-50/65">{r.name}</span>}
                  </button>
                </li>
              ))}
            </ul>
          )}
          {!selected && query && !searching && results.length === 0 && query.length >= 2 && (
            <p className="text-[11px] text-gray-400 mt-1">No matches. You can still enter the symbol manually.</p>
          )}
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3">
        <div>
          <label htmlFor={`${formId}-shares`} className="block text-xs font-semibold text-gray-500 dark:text-ink-50/65 mb-1">
            Shares
          </label>
          <input
            id={`${formId}-shares`}
            type="text"
            inputMode="decimal"
            value={shares}
            onChange={(e) => setShares(e.target.value)}
            placeholder="100"
            className="w-full px-3 py-2 border border-stone-200 dark:border-white/5 rounded-xl text-sm bg-white dark:bg-ink-750 text-brand-black dark:text-ink-50 focus:outline-none focus:ring-2 focus:ring-brand-green"
          />
        </div>
        <div>
          <label htmlFor={`${formId}-cost`} className="block text-xs font-semibold text-gray-500 dark:text-ink-50/65 mb-1">
            Cost basis <span className="text-gray-400">(optional)</span>
          </label>
          <input
            id={`${formId}-cost`}
            type="text"
            inputMode="decimal"
            value={costBasis}
            onChange={(e) => setCostBasis(e.target.value)}
            placeholder="0.00"
            className="w-full px-3 py-2 border border-stone-200 dark:border-white/5 rounded-xl text-sm bg-white dark:bg-ink-750 text-brand-black dark:text-ink-50 focus:outline-none focus:ring-2 focus:ring-brand-green"
          />
        </div>
      </div>

      <div className="flex justify-end gap-2">
        <button
          type="button"
          onClick={onCancel}
          className="px-3 py-1.5 text-xs font-medium text-gray-500 hover:text-brand-black dark:text-ink-50/65 dark:hover:text-ink-50"
        >
          Cancel
        </button>
        <button
          type="submit"
          disabled={saving}
          className="px-4 py-1.5 text-xs font-semibold bg-brand-green dark:bg-pine-deep text-white rounded-xl hover:bg-brand-green/90 disabled:opacity-50"
        >
          {saving ? "Saving…" : "Add holding"}
        </button>
      </div>
    </form>
  );
}
