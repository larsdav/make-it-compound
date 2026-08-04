"use client";

import { Fragment, useMemo, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { toast } from "sonner";
import { fmtCentsRound } from "@/lib/format";
import { nudgeClient } from "./actions";
import {
  ClientBudgetDetailPanel,
  CustomMiniCards,
  EnvelopeMiniBars,
  FiftyThirtyTwentyMiniRings,
  PayYourselfFirstBar,
  SetupNudgeButton,
  SetupStatusBadge,
  ThreeBucketBar,
  ZeroBasedMiniBars,
} from "./ClientBudgetPanel";
import type { ClientBudgetSummaryResponse } from "@/schemas/api/responses";
import Badge from "@/components/ui/Badge";
import Card from "@/components/ui/Card";
import EmptyState from "@/components/ui/EmptyState";
import { toastActionError } from "@/lib/errors/stale-deployment";

export interface ClientRow {
  customerId:    string;
  fullName:      string | null;
  connectedAt:   string;
  lastActiveAt:  string | null;
  nextSessionAt: string | null;
  plaidStatus:   "healthy" | "needs_reauth" | "no_connection";
  hasBudget:     boolean;
  budgetHealth:  "on_track" | "over_budget" | "needs_attention" | "no_data";
  budgetedCents: number;
  spentCents:    number;
  /** Budget-method rollup (null = no budget_setup row yet). */
  budgetSummary: ClientBudgetSummaryResponse | null;
  /** When the client changed their own budget method and the coach hasn't
   *  dismissed the review banner yet (Sprint 5); null once reviewed. */
  methodChangedAt: string | null;
  /** When the client's subscription ended (Gap 5) — connection soft-paused,
   *  data preserved; cleared automatically when they reactivate. */
  subscriptionEndedAt: string | null;
  /** Household sharing (Gap 2): one card per household — the badge shows
   *  the coach works with both partners through this single client. */
  household: { hasPartner: boolean; partnerName: string | null };
}

function SubscriptionEndedBadge() {
  return (
    <Badge
      size="xs"
      variant="neutral-outline"
      title="This client's subscription has ended. Their data is preserved; if they resubscribe, the connection restores automatically."
      className="whitespace-nowrap align-middle"
    >
      Subscription ended
    </Badge>
  );
}

/** Compact, always-visible roster cue for a client who changed budget
 *  methods (Sprint 5) — shown in the COLLAPSED row/card regardless of
 *  `budgetSummary` (null or an unrecognized method must still surface it).
 *  The full dismissible MethodChangedBanner stays in the expanded panel. */
function MethodChangedBadge({ changedAt }: { changedAt: string }) {
  return (
    <Badge
      size="xs"
      variant="amber"
      title={`Changed budget method on ${fmtDate(changedAt)} — review recommended`}
      className="whitespace-nowrap align-middle"
    >
      Method changed
    </Badge>
  );
}

function HouseholdBadge({ clientName, partnerName }: { clientName: string | null; partnerName: string | null }) {
  const label = partnerName
    ? `Household — ${clientName ?? "Client"} & ${partnerName}`
    : "Household";
  return (
    <Badge size="xs" variant="green-outline" title={label} className="whitespace-nowrap align-middle">
      <svg viewBox="0 0 20 20" fill="currentColor" className="h-3 w-3" aria-hidden="true">
        <path d="M10 2 2.5 8.5V17a1 1 0 0 0 1 1H8v-5h4v5h4.5a1 1 0 0 0 1-1V8.5L10 2Z" />
      </svg>
      Household
    </Badge>
  );
}

/** True when a custom-method client's COMPLETED setup has no summary behind
 *  it — the coach's template/snapshot is missing (Gap 7). The client side
 *  shows "contact your coach"; this badge tells the coach they're the fix. */
function customTemplateMissing(summary: ClientBudgetSummaryResponse | null): boolean {
  return !!summary && summary.method === "custom" && summary.setupComplete && !summary.custom;
}

function CustomTemplateMissingBadge() {
  return (
    <Badge size="xs" variant="rose-outline" className="whitespace-nowrap">
      <svg viewBox="0 0 20 20" fill="currentColor" className="h-3 w-3" aria-hidden="true">
        <path fillRule="evenodd" d="M8.485 2.495c.673-1.167 2.357-1.167 3.03 0l6.28 10.875c.673 1.167-.17 2.625-1.516 2.625H3.72c-1.347 0-2.189-1.458-1.515-2.625l6.28-10.875ZM10 6a.75.75 0 0 1 .75.75v3.5a.75.75 0 0 1-1.5 0v-3.5A.75.75 0 0 1 10 6Zm0 9a1 1 0 1 0 0-2 1 1 0 0 0 0 2Z" clipRule="evenodd" />
      </svg>
      Custom template missing — action needed
    </Badge>
  );
}

type Filter = "all" | "active" | "needs_attention" | "inactive";

function fmtDate(iso: string | null): string {
  if (!iso) return "—";
  return new Date(iso).toLocaleDateString("en-US", {
    month: "short", day: "numeric", year: "numeric", timeZone: "UTC",
  });
}

function fmtSessionDate(iso: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  const now = new Date();
  const diffMs = d.getTime() - now.getTime();
  const diffDays = Math.ceil(diffMs / 86_400_000);
  if (diffDays < 0) return "Overdue";
  if (diffDays === 0) return "Today";
  if (diffDays === 1) return "Tomorrow";
  if (diffDays <= 6) return `${diffDays}d`;
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
}

const fmtCents = fmtCentsRound;

function daysAgo(iso: string | null): number | null {
  if (!iso) return null;
  return Math.floor((Date.now() - new Date(iso).getTime()) / 86_400_000);
}

const VALID_FILTERS: Filter[] = ["all", "active", "needs_attention", "inactive"];
function parseFilter(raw: string | null): Filter {
  return VALID_FILTERS.includes(raw as Filter) ? (raw as Filter) : "all";
}

export default function ClientsTable({ rows }: { rows: ClientRow[] }) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [filter, setFilter] = useState<Filter>(() => parseFilter(searchParams.get("filter")));
  const [query,  setQuery]  = useState("");
  const [pendingNudge, startTransition] = useTransition();
  const [nudgingId, setNudgingId] = useState<string | null>(null);
  // Inline budget-detail accordion. `?client=<id>` (the deep link in the
  // setup-completed coach email) opens that client's panel on load.
  const [expandedId, setExpandedId] = useState<string | null>(() => searchParams.get("client"));

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return rows
      .filter((r) => {
        if (filter === "all") return true;
        const d = daysAgo(r.lastActiveAt);
        if (filter === "active")          return d !== null && d <= 7;
        if (filter === "needs_attention") return r.budgetHealth === "needs_attention" || r.budgetHealth === "over_budget" || r.plaidStatus === "needs_reauth";
        if (filter === "inactive")        return d === null || d > 30;
        return true;
      })
      .filter((r) => !q || (r.fullName ?? "").toLowerCase().includes(q));
  }, [rows, filter, query]);

  function counts() {
    let a = 0, n = 0, i = 0;
    for (const r of rows) {
      const d = daysAgo(r.lastActiveAt);
      if (d !== null && d <= 7) a++;
      if (r.budgetHealth === "needs_attention" || r.budgetHealth === "over_budget" || r.plaidStatus === "needs_reauth") n++;
      if (d === null || d > 30) i++;
    }
    return { all: rows.length, active: a, needs_attention: n, inactive: i };
  }
  const c = counts();

  function handleNudge(customerId: string) {
    setNudgingId(customerId);
    startTransition(async () => {
      try {
        const res = await nudgeClient(customerId);
        if (res.ok) {
          toast.success("Check-in email sent");
          router.refresh();
        } else {
          toast.error(res.error);
        }
      } catch (err) {
        toastActionError(err, "Couldn't reach the server. Please try again.");
      } finally {
        setNudgingId(null);
      }
    });
  }

  const filters: { id: Filter; label: string; count: number }[] = [
    { id: "all",             label: "All",              count: c.all },
    { id: "active",          label: "Active 7d",        count: c.active },
    { id: "needs_attention", label: "Needs Attention",  count: c.needs_attention },
    { id: "inactive",        label: "Inactive 30+",     count: c.inactive },
  ];

  return (
    <div>
      {/* Filter chips + search */}
      <div className="flex flex-col sm:flex-row sm:items-center gap-3 mb-4">
        <div className="flex flex-wrap gap-2">
          {filters.map((f) => (
            <button
              key={f.id}
              type="button"
              onClick={() => {
                setFilter(f.id);
                const params = new URLSearchParams(searchParams.toString());
                if (f.id === "all") params.delete("filter"); else params.set("filter", f.id);
                router.replace(`/coach?${params.toString()}`, { scroll: false });
              }}
              className={`px-3 py-1.5 rounded-full text-xs font-semibold border transition-colors ${
                filter === f.id
                  ? "bg-brand-green dark:bg-pine-deep text-white border-brand-green"
                  : "bg-white dark:bg-ink-800 border-stone-200 dark:border-white/5 text-gray-500 dark:text-ink-50/65 hover:border-brand-green hover:text-brand-green"
              }`}
            >
              {f.label} <span className="font-normal">({f.count})</span>
            </button>
          ))}
        </div>
        <div className="sm:ml-auto">
          <label htmlFor="coach-clients-search" className="sr-only">
            Search clients by name
          </label>
          <input
            id="coach-clients-search"
            type="search"
            placeholder="Search by name…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            className="w-full sm:w-64 rounded-xl border border-stone-200 dark:border-white/5 px-3 py-1.5 text-sm bg-white dark:bg-ink-800 text-brand-black dark:text-ink-50 placeholder:text-gray-400 focus:outline-none focus:ring-2 focus:ring-brand-green"
          />
        </div>
      </div>

      {visible.length === 0 ? (
        <div className="bg-white dark:bg-ink-800 rounded-2xl" role="status">
          <EmptyState title="No clients match this filter." />
        </div>
      ) : (
        <>
          {/* Mobile: card stack — the table's min-width forces horizontal
              scrolling on phones, so below md we render the same data as
              tappable cards instead. */}
          <ul className="md:hidden space-y-3">
            {visible.map((c) => {
              const d = daysAgo(c.lastActiveAt);
              const stale = d === null || d > 14;
              return (
                <li key={c.customerId} className="bg-white dark:bg-ink-800 rounded-2xl border border-stone-200/70 dark:border-white/8 shadow-sm p-4">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="text-sm font-semibold text-brand-black dark:text-ink-50 truncate">
                        {c.fullName ?? <span className="text-gray-500 dark:text-ink-50/65 font-normal">(no name set)</span>}
                        {c.household.hasPartner && (
                          <span className="ml-2"><HouseholdBadge clientName={c.fullName} partnerName={c.household.partnerName} /></span>
                        )}
                      </p>
                      <p className="text-xs text-gray-500 dark:text-ink-50/65 mt-0.5">
                        Last active {c.lastActiveAt ? fmtDate(c.lastActiveAt) : "Never"}
                        {c.nextSessionAt && (
                          <span className={`ml-2 font-semibold ${new Date(c.nextSessionAt) <= new Date() ? "text-rose-600" : "text-brand-green"}`}>
                            · {fmtSessionDate(c.nextSessionAt)}
                          </span>
                        )}
                      </p>
                    </div>
                    <Link
                      href={`/coach/clients/${c.customerId}`}
                      className="shrink-0 text-sm font-semibold text-brand-green dark:text-emerald-400 hover:underline"
                    >
                      View →
                    </Link>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 mt-3">
                    {c.subscriptionEndedAt && <SubscriptionEndedBadge />}
                    {c.methodChangedAt && <MethodChangedBadge changedAt={c.methodChangedAt} />}
                    <SetupStatusBadge summary={c.budgetSummary} />
                    {customTemplateMissing(c.budgetSummary) && <CustomTemplateMissingBadge />}
                    <BudgetBadge health={c.budgetHealth} budgetedCents={c.budgetedCents} spentCents={c.spentCents} />
                    <PlaidBadge status={c.plaidStatus} />
                    {stale && (
                      <button
                        type="button"
                        onClick={() => handleNudge(c.customerId)}
                        disabled={pendingNudge && nudgingId === c.customerId}
                        className="ml-auto text-xs font-semibold text-amber-700 dark:text-brand-gold-light hover:underline disabled:opacity-50 min-h-[32px]"
                        title="Send a check-in email"
                      >
                        {pendingNudge && nudgingId === c.customerId ? "Sending…" : "Nudge"}
                      </button>
                    )}
                  </div>
                  {c.budgetSummary &&
                    ((c.budgetSummary.method === "plan_ahead" && c.budgetSummary.planAhead) ||
                     (c.budgetSummary.method === "zero_based" && c.budgetSummary.zeroBased) ||
                     (c.budgetSummary.method === "fifty_thirty_twenty" && c.budgetSummary.fiftyThirtyTwenty) ||
                     (c.budgetSummary.method === "custom" && c.budgetSummary.custom) ||
                     (c.budgetSummary.method === "pay_yourself_first" && c.budgetSummary.payYourselfFirst) ||
                     (c.budgetSummary.method === "envelope" && c.budgetSummary.envelope)) && (
                    <div className="flex items-center mt-3">
                      <button
                        type="button"
                        onClick={() => setExpandedId((prev) => (prev === c.customerId ? null : c.customerId))}
                        aria-expanded={expandedId === c.customerId}
                        className="ml-auto text-xs font-semibold text-brand-green dark:text-emerald-400 hover:underline min-h-[32px]"
                      >
                        {expandedId === c.customerId ? "Hide plan ▴" : "View plan ▾"}
                      </button>
                    </div>
                  )}
                  {c.budgetSummary && !c.budgetSummary.setupComplete && (
                    <div className="mt-2">
                      <SetupNudgeButton clientId={c.customerId} />
                    </div>
                  )}
                  {expandedId === c.customerId &&
                    (c.budgetSummary?.method === "plan_ahead" || c.budgetSummary?.method === "zero_based" || c.budgetSummary?.method === "fifty_thirty_twenty" || c.budgetSummary?.method === "custom" || c.budgetSummary?.method === "pay_yourself_first" || c.budgetSummary?.method === "envelope") && (
                    <div className="mt-3">
                      <div className="flex flex-col gap-2 mb-3">
                        {c.budgetSummary.method === "plan_ahead" && <ThreeBucketBar summary={c.budgetSummary} />}
                        {c.budgetSummary.method === "zero_based" && <ZeroBasedMiniBars summary={c.budgetSummary} />}
                        {c.budgetSummary.method === "fifty_thirty_twenty" && <FiftyThirtyTwentyMiniRings summary={c.budgetSummary} />}
                        {c.budgetSummary.method === "custom" && <CustomMiniCards summary={c.budgetSummary} />}
                        {c.budgetSummary.method === "pay_yourself_first" && <PayYourselfFirstBar summary={c.budgetSummary} />}
                        {c.budgetSummary.method === "envelope" && <EnvelopeMiniBars summary={c.budgetSummary} />}
                        {c.methodChangedAt && (
                          <MethodChangedBanner clientName={c.fullName} clientId={c.customerId} changedAt={c.methodChangedAt} />
                        )}
                      </div>
                      <ClientBudgetDetailPanel
                        clientId={c.customerId}
                        clientName={c.fullName}
                        summary={c.budgetSummary}
                      />
                    </div>
                  )}
                </li>
              );
            })}
          </ul>

          {/* Desktop: full table */}
          <Card className="hidden md:block overflow-hidden overflow-x-auto">
            <table className="w-full min-w-[720px]" aria-label="Connected clients">
            <thead className="bg-stone-50 dark:bg-ink-750 text-xs uppercase tracking-wider text-gray-500 dark:text-ink-50/65">
              <tr>
                <th className="text-left px-6 py-3">Client</th>
                <th className="text-left px-6 py-3">Last Active</th>
                <th className="text-left px-6 py-3">Next Session</th>
                <th className="text-left px-6 py-3">Budget Health</th>
                <th className="text-left px-6 py-3">Setup</th>
                <th className="text-left px-6 py-3">Sync</th>
                <th className="text-right px-6 py-3"></th>
              </tr>
            </thead>
            <tbody>
              {visible.map((c) => {
                const d = daysAgo(c.lastActiveAt);
                const stale = d === null || d > 14;
                const sessionOverdue = c.nextSessionAt && new Date(c.nextSessionAt) <= new Date();
                const isPlanAhead = c.budgetSummary?.method === "plan_ahead";
                const isZeroBased = c.budgetSummary?.method === "zero_based";
                const isFiftyThirtyTwenty = c.budgetSummary?.method === "fifty_thirty_twenty";
                const isCustom = c.budgetSummary?.method === "custom";
                const isPayYourselfFirst = c.budgetSummary?.method === "pay_yourself_first";
                const isEnvelope = c.budgetSummary?.method === "envelope";
                const hasMethodDetail = isPlanAhead || isZeroBased || isFiftyThirtyTwenty || isCustom || isPayYourselfFirst || isEnvelope;
                const expanded = expandedId === c.customerId;
                return (
                  <Fragment key={c.customerId}>
                  <tr className="border-t border-stone-100 dark:border-white/8">
                    <td className="px-6 py-4 text-sm text-brand-black dark:text-ink-50">
                      {c.fullName ?? <span className="text-gray-500 dark:text-ink-50/65">(no name set)</span>}
                      {c.household.hasPartner && (
                        <span className="ml-2"><HouseholdBadge clientName={c.fullName} partnerName={c.household.partnerName} /></span>
                      )}
                      {c.subscriptionEndedAt && (
                        <span className="ml-2"><SubscriptionEndedBadge /></span>
                      )}
                      {c.methodChangedAt && (
                        <span className="ml-2"><MethodChangedBadge changedAt={c.methodChangedAt} /></span>
                      )}
                    </td>
                    <td className="px-6 py-4 text-sm text-gray-500 dark:text-ink-50/65">
                      {c.lastActiveAt ? fmtDate(c.lastActiveAt) : <span className="text-gray-500 dark:text-ink-50/65">Never</span>}
                    </td>
                    <td className="px-6 py-4 text-sm">
                      {c.nextSessionAt ? (
                        <span className={`font-semibold ${sessionOverdue ? "text-rose-600" : "text-brand-black dark:text-ink-50"}`}>
                          {fmtSessionDate(c.nextSessionAt)}
                        </span>
                      ) : (
                        <span className="text-gray-500 dark:text-ink-50/65">—</span>
                      )}
                    </td>
                    <td className="px-6 py-4 text-sm"><BudgetBadge health={c.budgetHealth} budgetedCents={c.budgetedCents} spentCents={c.spentCents} /></td>
                    <td className="px-6 py-4 text-sm">
                      <div className="flex flex-col gap-1.5">
                        <SetupStatusBadge summary={c.budgetSummary} />
                        {customTemplateMissing(c.budgetSummary) && <CustomTemplateMissingBadge />}
                        {c.budgetSummary && !c.budgetSummary.setupComplete && (
                          <SetupNudgeButton clientId={c.customerId} />
                        )}
                      </div>
                    </td>
                    <td className="px-6 py-4 text-sm"><PlaidBadge status={c.plaidStatus} /></td>
                    <td className="px-6 py-4 text-right whitespace-nowrap">
                      {stale && (
                        <button
                          type="button"
                          onClick={() => handleNudge(c.customerId)}
                          disabled={pendingNudge && nudgingId === c.customerId}
                          className="mr-3 text-xs font-semibold text-amber-700 dark:text-brand-gold-light hover:underline disabled:opacity-50"
                          title="Send a check-in email"
                        >
                          {pendingNudge && nudgingId === c.customerId ? "Sending…" : "Nudge"}
                        </button>
                      )}
                      {hasMethodDetail && (
                        <button
                          type="button"
                          onClick={() => setExpandedId((prev) => (prev === c.customerId ? null : c.customerId))}
                          aria-expanded={expanded}
                          className="mr-3 text-sm font-semibold text-brand-green dark:text-emerald-400 hover:underline"
                        >
                          {expanded ? "Hide plan ▴" : "Plan ▾"}
                        </button>
                      )}
                      <Link
                        href={`/coach/clients/${c.customerId}`}
                        className="text-sm font-semibold text-brand-green dark:text-emerald-400 hover:underline"
                      >
                        View →
                      </Link>
                    </td>
                  </tr>
                  {expanded && hasMethodDetail && c.budgetSummary && (
                    <tr className="border-t border-stone-100 dark:border-white/8">
                      <td colSpan={7} className="px-4 pb-4">
                        <div className="flex flex-col gap-2 mb-3">
                          {isPlanAhead && c.budgetSummary.planAhead && <ThreeBucketBar summary={c.budgetSummary} />}
                          {isZeroBased && c.budgetSummary.zeroBased && <ZeroBasedMiniBars summary={c.budgetSummary} />}
                          {isFiftyThirtyTwenty && c.budgetSummary.fiftyThirtyTwenty && <FiftyThirtyTwentyMiniRings summary={c.budgetSummary} />}
                          {isCustom && c.budgetSummary.custom && <CustomMiniCards summary={c.budgetSummary} />}
                          {isPayYourselfFirst && c.budgetSummary.payYourselfFirst && <PayYourselfFirstBar summary={c.budgetSummary} />}
                          {isEnvelope && c.budgetSummary.envelope && <EnvelopeMiniBars summary={c.budgetSummary} />}
                          {c.methodChangedAt && (
                            <MethodChangedBanner clientName={c.fullName} clientId={c.customerId} changedAt={c.methodChangedAt} />
                          )}
                        </div>
                        <ClientBudgetDetailPanel
                          clientId={c.customerId}
                          clientName={c.fullName}
                          summary={c.budgetSummary}
                        />
                      </td>
                    </tr>
                  )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
          </Card>
        </>
      )}
    </div>
  );
}

function BudgetBadge({ health, budgetedCents, spentCents }: {
  health: ClientRow["budgetHealth"];
  budgetedCents: number;
  spentCents: number;
}) {
  const variants = {
    on_track:        "emerald",
    over_budget:     "rose",
    needs_attention: "amber",
    no_data:         "neutral",
  } as const;
  const label = {
    on_track:        "On Track",
    over_budget:     "Over Budget",
    needs_attention: "Needs Attention",
    no_data:         "No Data",
  } as const;
  const showAmount = (health === "on_track" || health === "over_budget") && budgetedCents > 0;
  return (
    <Badge size="sm" variant={variants[health]}>
      {label[health]}
      {showAmount && (
        <span className="font-normal">
          {fmtCents(spentCents)}/{fmtCents(budgetedCents)}
        </span>
      )}
    </Badge>
  );
}

/**
 * "Method changed — review recommended" banner on the client card (Sprint 5).
 * Shown while coach_connections.method_changed_reviewed = 0; the dismiss
 * button acknowledges via POST and refreshes the roster. Optimistic hide —
 * a failed acknowledge brings it back with a toast.
 */
function MethodChangedBanner({ clientName, clientId, changedAt }: {
  clientName: string | null;
  clientId: string;
  changedAt: string;
}) {
  const router = useRouter();
  const [hidden, setHidden] = useState(false);
  const [pending, startTransition] = useTransition();
  if (hidden) return null;

  function handleDismiss() {
    setHidden(true);
    startTransition(async () => {
      try {
        const res = await fetch(`/api/coach/clients/${clientId}/acknowledge-method-change`, { method: "POST" });
        if (!res.ok) throw new Error("acknowledge failed");
        router.refresh();
      } catch {
        setHidden(false);
        toast.error("Couldn't dismiss the banner. Please try again.");
      }
    });
  }

  return (
    <div className="flex items-start gap-2 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900/40 px-3 py-2">
      <p className="flex-1 text-xs text-amber-800 dark:text-amber-200 leading-relaxed">
        {clientName ?? "This client"} changed methods on {fmtDate(changedAt)} — review recommended
      </p>
      <button
        type="button"
        onClick={handleDismiss}
        disabled={pending}
        aria-label="Dismiss method-change notice"
        className="shrink-0 text-xs font-semibold text-amber-700 dark:text-amber-300 hover:underline disabled:opacity-50"
      >
        Dismiss
      </button>
    </div>
  );
}

function PlaidBadge({ status }: { status: ClientRow["plaidStatus"] }) {
  const variants = {
    healthy:        "emerald",
    needs_reauth:   "rose",
    no_connection:  "neutral",
  } as const;
  const label = {
    healthy:        "Synced",
    needs_reauth:   "Needs reauth",
    no_connection:  "No bank",
  } as const;
  return (
    <Badge size="sm" variant={variants[status]}>
      {label[status]}
    </Badge>
  );
}
