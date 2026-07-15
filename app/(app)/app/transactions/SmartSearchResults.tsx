"use client";

/**
 * Smart ("AI") transaction search panel (Gap 9; upgraded 2026-07-14).
 *
 * Rendered UNCONDITIONALLY on the transactions page (own attention slot —
 * see page.tsx) so its example-query chips are discoverable even before the
 * user has typed anything. Three states, driven entirely off the `query`
 * prop (the page's `?q=` search param, the same value TransactionFilters'
 * plain-keyword box writes):
 *
 *  - IDLE (`query` empty) — example chips. Clicking one "fills + submits"
 *    by pushing `?q=<chip text>` onto the URL (preserving every other
 *    filter param) via `router.push` — this component owns its own
 *    navigation rather than reaching into TransactionFilters (out of scope
 *    here), so the URL round-trip through the server component is the
 *    hand-off point. The URL is the single source of truth both boxes read.
 *  - LOADING (`query` present, no response for it yet) — named skeleton,
 *    never a spinner (platform rule).
 *  - RESULTS — POST /api/app/transactions/search, RACED two ways per
 *    request (2026-07-14 smart pipeline, specs/ai-features.md): a `fast:
 *    true` call (deterministic intent only, no LLM/rerank) renders first,
 *    then the full call (AI intent upgrade + rerank) silently replaces it
 *    when it lands. An incrementing request id guards both against
 *    out-of-order arrivals across query changes AND against a late `fast`
 *    response clobbering an already-landed `full` one for the same query.
 *    Hits split into "Matches" (source: exact|both) and "Related" (source:
 *    semantic) when the server sends `source`; older servers (no `source`)
 *    render one flat list exactly as before. `intent` (when it carries any
 *    constraint) renders as removable pills above the results — removing
 *    one strips the matching phrase from the query text (best-effort regex,
 *    mirroring lib/search/txn-query-intent.ts's own patterns) and re-runs
 *    the search via the same URL hand-off.
 *
 * Each result row (2026-07-15) is a Link to /app/transactions/[id] — the
 * single-transaction detail page — so a hit is a destination, not just a
 * preview; cmd/ctrl-click opens it in a new tab like any other link.
 *
 * Strictly an enhancement throughout: any fetch failure renders nothing
 * (idle/loading states are the only guaranteed UI) and the keyword results
 * below always stand alone.
 */

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { BUDGET_METHOD_INFO } from "@/lib/budget-methods/types";
import type { TransactionSearchResponse, TransactionSearchResult } from "@/schemas/api/responses";
import Card from "@/components/ui/Card";
import { Skeleton } from "@/components/ui/skeleton";

type SearchIntent = NonNullable<TransactionSearchResponse["intent"]>;

function fmt(cents: number) {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(Math.abs(cents) / 100);
}

function fmtDollars(cents: number): string {
  const v = cents / 100;
  return `$${Number.isInteger(v) ? v : v.toFixed(2)}`;
}

function formatDateShort(iso: string): string {
  const d = new Date(`${iso}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return iso;
  return new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" }).format(d);
}

const EXAMPLE_QUERIES = [
  "coffee last month",
  "refunds this year",
  "subscriptions under $15",
  "over $100 in june",
];

// ── Best-effort phrase stripping for pill removal ────────────────────────
// Mirrors (a loose subset of) the patterns lib/search/txn-query-intent.ts's
// deterministic parser matches — good enough to clean up the query text,
// not a re-implementation of the parser.
const DATE_STRIP: RegExp[] = [
  /\blast\s+\d{1,2}\s+(?:day|week|month)s?\b/gi,
  /\blast\s+month\b/gi, /\bthis\s+month\b/gi,
  /\blast\s+week\b/gi, /\bthis\s+week\b/gi,
  /\byear\s+to\s+date\b/gi, /\bytd\b/gi, /\bthis\s+year\b/gi, /\blast\s+year\b/gi,
  /\byesterday\b/gi, /\btoday\b/gi,
  /\bsince\s+[a-z]{3,9}\.?\s*\d{0,4}\b/gi,
  /\b(?:in\s+)?(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?\s*\d{0,4}\b/gi,
  /\b(?:in\s+)?(?:19|20)\d{2}\b/gi,
];
const AMOUNT_STRIP: RegExp[] = [
  /\bbetween\s+\$?\d[\d,]*(?:\.\d{1,2})?\s+(?:and|-)\s+\$?\d[\d,]*(?:\.\d{1,2})?\b/gi,
  /\b(?:over|above|more than|greater than|at least|bigger than)\s+\$?\d[\d,]*(?:\.\d{1,2})?\b/gi,
  /\b(?:under|below|less than|at most|cheaper than|smaller than)\s+\$?\d[\d,]*(?:\.\d{1,2})?\b/gi,
  /\b(?:around|about|roughly|approximately)\s+\$?\d[\d,]*(?:\.\d{1,2})?\b/gi,
  /\$\s*\d[\d,]*(?:\.\d{1,2})?\b/gi,
];
const DIRECTION_STRIP: RegExp[] = [
  /\b(?:refunds?|refunded|deposits?|deposited|income|received|got\s+back|credited|credits?|reimburse(?:d|ments?)?|paychecks?|payouts?)\b/gi,
  /\b(?:spent|spend|spending|paid|bought|purchased?|purchases)\b/gi,
];

interface IntentPill {
  key: string;
  label: string;
  strip: RegExp[];
}

function buildIntentPills(intent: SearchIntent): IntentPill[] {
  const pills: IntentPill[] = [];
  if (intent.dateFrom || intent.dateTo) {
    let label: string;
    if (intent.dateFrom && intent.dateTo) {
      label = intent.dateFrom === intent.dateTo
        ? formatDateShort(intent.dateFrom)
        : `${formatDateShort(intent.dateFrom)} – ${formatDateShort(intent.dateTo)}`;
    } else if (intent.dateFrom) {
      label = `since ${formatDateShort(intent.dateFrom)}`;
    } else {
      label = `before ${formatDateShort(intent.dateTo!)}`;
    }
    pills.push({ key: "date", label, strip: DATE_STRIP });
  }
  if (intent.amountMinCents !== null || intent.amountMaxCents !== null) {
    let label: string;
    if (intent.amountMinCents !== null && intent.amountMaxCents !== null) {
      label = `${fmtDollars(intent.amountMinCents)} – ${fmtDollars(intent.amountMaxCents)}`;
    } else if (intent.amountMinCents !== null) {
      label = `over ${fmtDollars(intent.amountMinCents)}`;
    } else {
      label = `under ${fmtDollars(intent.amountMaxCents!)}`;
    }
    pills.push({ key: "amount", label, strip: AMOUNT_STRIP });
  }
  if (intent.direction) {
    pills.push({
      key: "direction",
      label: intent.direction === "income" ? "money in" : "money out",
      strip: DIRECTION_STRIP,
    });
  }
  return pills;
}

interface SearchState {
  query: string;
  data: TransactionSearchResponse;
  /** true = this is the `fast` (deterministic-only) response; the full
   *  response is still expected and will replace it in place. */
  isFast: boolean;
  fullPending: boolean;
}

function ResultRow({ t }: { t: TransactionSearchResult }) {
  return (
    <li>
      <Link
        href={`/app/transactions/${t.id}`}
        className="px-5 py-2.5 flex items-center gap-3 hover:bg-stone-50 dark:hover:bg-ink-750 transition-colors"
      >
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium text-brand-black dark:text-ink-50 truncate">
            {t.merchantName ?? t.name}
          </p>
          <p className="text-xs text-gray-400 dark:text-ink-50/50">
            {t.date}
            {t.category ? ` · ${t.category.name}` : ""}
          </p>
        </div>
        {t.bucketOrCategory && (
          <span
            className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-semibold bg-stone-100 dark:bg-ink-750 text-gray-600 dark:text-ink-50/80 shrink-0 max-w-[10rem] truncate"
            title={t.budgetMethod ? `${BUDGET_METHOD_INFO[t.budgetMethod].name} · ${t.bucketOrCategory}` : t.bucketOrCategory}
          >
            {t.bucketOrCategory}
          </span>
        )}
        <span className={`text-sm font-semibold shrink-0 ${t.amountCents < 0 ? "text-emerald-600 dark:text-emerald-400" : "text-brand-black dark:text-ink-50"}`}>
          {t.amountCents < 0 ? "+" : ""}{fmt(t.amountCents)}
        </span>
        <span className="text-gray-300 dark:text-ink-50/40 shrink-0" aria-hidden="true">›</span>
      </Link>
    </li>
  );
}

function ResultsSkeleton() {
  return (
    <Card bordered className="mb-4 overflow-hidden" aria-busy="true" aria-label="Searching transactions">
      <div className="px-5 pt-4 pb-2 flex items-center gap-2">
        <Skeleton className="h-4 w-28" rounded="sm" />
      </div>
      <ul className="divide-y divide-stone-100 dark:divide-white/8">
        {[0, 1, 2].map((i) => (
          <li key={i} className="px-5 py-2.5 flex items-center gap-3">
            <div className="min-w-0 flex-1 space-y-1.5">
              <Skeleton className="h-4 w-1/2" rounded="sm" delay={i * 80} />
              <Skeleton className="h-3 w-1/3" rounded="sm" tone="subtle" delay={i * 80} />
            </div>
            <Skeleton className="h-4 w-14 shrink-0" rounded="sm" delay={i * 80} />
          </li>
        ))}
      </ul>
    </Card>
  );
}

export default function SmartSearchResults({ query }: { query: string }) {
  const router = useRouter();
  const q = query.trim();
  const reqIdRef = useRef(0);
  const [state, setState] = useState<SearchState | null>(null);
  const [feedbackSentFor, setFeedbackSentFor] = useState<string | null>(null);

  function navigateWithQuery(nextQuery: string) {
    if (typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    const trimmed = nextQuery.trim();
    if (trimmed) params.set("q", trimmed); else params.delete("q");
    router.push(`${window.location.pathname}?${params.toString()}`);
  }

  useEffect(() => {
    // Idle (empty) and too-short queries never fetch. `state` is simply left
    // as-is (never reset synchronously here) — the render below returns
    // before ever reading it for q.length < 3, exactly the "stale results
    // stop rendering instead of being cleared in the effect" pattern this
    // panel has always used (react-hooks/set-state-in-effect).
    if (q.length < 3) return;

    const id = ++reqIdRef.current;
    let cancelled = false;

    const run = async (fast: boolean) => {
      try {
        const res = await fetch("/api/app/transactions/search", {
          method:  "POST",
          headers: { "Content-Type": "application/json" },
          body:    JSON.stringify({ query: q, limit: 20, ...(fast ? { fast: true } : {}) }),
        });
        if (!res.ok || cancelled || reqIdRef.current !== id) return;
        const data = (await res.json()) as TransactionSearchResponse;
        if (cancelled || reqIdRef.current !== id) return; // a newer query superseded this one
        setState((prev) => {
          // A late `fast` response never clobbers an already-landed `full`
          // response for the same query.
          if (fast && prev && prev.query === q && !prev.isFast) return prev;
          return { query: q, data, isFast: fast, fullPending: fast };
        });
      } catch {
        // AI search is never on the critical path — fail silently.
      }
    };

    void run(true);
    void run(false);
    return () => { cancelled = true; };
  }, [q]);

  // ── Idle: nothing typed yet — the whole point is discoverability ──────────
  if (q.length === 0) {
    // Deliberately NOT a card with a heading: this is a hint belonging to
    // the ONE search box above, not a second search feature (2026-07-14
    // user feedback — the branded "Smart Search" card read as a separate,
    // competing search).
    return (
      <div className="mb-4 flex flex-wrap items-center gap-2 px-1">
        <span className="text-xs text-gray-400 dark:text-ink-50/50">Try:</span>
        <div className="flex flex-wrap gap-2">
          {EXAMPLE_QUERIES.map((ex) => (
            <button
              key={ex}
              type="button"
              onClick={() => navigateWithQuery(ex)}
              className="px-3 py-1.5 rounded-full text-xs font-medium bg-stone-100 dark:bg-ink-750 text-gray-600 dark:text-ink-50/80 hover:bg-brand-green/10 hover:text-brand-green dark:hover:bg-pine/15 dark:hover:text-mint transition-colors"
            >
              {ex}
            </button>
          ))}
        </div>
      </div>
    );
  }

  if (q.length < 3) return null; // too short to mean anything semantically

  // ── Loading: nothing landed yet for this query ─────────────────────────────
  if (!state || state.query !== q) return <ResultsSkeleton />;

  const { data, isFast, fullPending } = state;
  const results = data.transactions;
  const hasSourceTag = results.some((t) => t.source);
  const matches = hasSourceTag ? results.filter((t) => t.source === "exact" || t.source === "both") : results;
  const related = hasSourceTag ? results.filter((t) => t.source === "semantic") : [];
  const pills = data.intent ? buildIntentPills(data.intent) : [];

  if (results.length === 0) {
    // Fast leg came back empty but the full (AI-upgraded) leg is still in
    // flight — keep showing the skeleton rather than flashing "no matches"
    // for a query that might yet resolve.
    if (fullPending) return <ResultsSkeleton />;
    // Say so instead of vanishing — a silently-absent section reads as "the
    // feature is gone" now that it carries no standalone branding
    // (2026-07-14 user feedback, twice in one day).
    return (
      <p className="mb-4 px-1 text-xs text-gray-400 dark:text-ink-50/50">
        No matches by meaning, dates, or amounts for &ldquo;{q}&rdquo; — the list below shows plain-text filter results only.
      </p>
    );
  }

  return (
    <Card bordered className="mb-4 overflow-hidden">
      <div className="px-5 pt-4 pb-2 flex items-center gap-2 flex-wrap">
        <h2 className="text-sm font-bold text-brand-black dark:text-ink-50">Best matches</h2>
        <span className="text-xs text-gray-400 dark:text-ink-50/50">
          for &ldquo;{q}&rdquo; — by meaning, dates, and amounts
        </span>
        {isFast && fullPending && (
          <span className="text-[10px] text-gray-400 dark:text-ink-50/40 italic">refining…</span>
        )}
      </div>

      {pills.length > 0 && (
        <div className="px-5 pb-2 flex flex-wrap gap-1.5">
          {pills.map((p) => (
            <button
              key={p.key}
              type="button"
              onClick={() => {
                let next = q;
                for (const re of p.strip) next = next.replace(re, " ");
                navigateWithQuery(next.replace(/\s+/g, " ").trim());
              }}
              aria-label={`Remove filter ${p.label}`}
              className="flex items-center gap-1 px-2 py-1 rounded-lg bg-stone-100 dark:bg-ink-750 text-xs font-medium text-gray-600 dark:text-ink-50/80 hover:bg-stone-200 dark:hover:bg-ink-700 transition-colors"
            >
              <span>{p.label}</span>
              <span className="text-gray-400 shrink-0" aria-hidden="true">✕</span>
            </button>
          ))}
        </div>
      )}

      {hasSourceTag ? (
        <>
          {matches.length > 0 && (
            <>
              <div className="px-5 pt-1 pb-1 text-[11px] font-semibold uppercase tracking-wider text-gray-400 dark:text-ink-50/50">
                Matches
              </div>
              <ul className="divide-y divide-stone-100 dark:divide-white/8">
                {matches.map((t) => <ResultRow key={t.id} t={t} />)}
              </ul>
            </>
          )}
          {related.length > 0 && (
            <>
              <div className="px-5 pt-2 pb-1 text-[11px] font-semibold uppercase tracking-wider text-gray-400 dark:text-ink-50/50">
                Related
              </div>
              <ul className="divide-y divide-stone-100 dark:divide-white/8">
                {related.map((t) => <ResultRow key={t.id} t={t} />)}
              </ul>
            </>
          )}
        </>
      ) : (
        <ul className="divide-y divide-stone-100 dark:divide-white/8">
          {results.map((t) => <ResultRow key={t.id} t={t} />)}
        </ul>
      )}

      {/* ── Feedback ── */}
      <div className="px-5 py-3 border-t border-stone-100 dark:border-white/8 flex items-center gap-2">
        {feedbackSentFor === q ? (
          <span className="text-xs text-gray-400 dark:text-ink-50/50">Thanks!</span>
        ) : (
          <>
            <span className="text-xs text-gray-400 dark:text-ink-50/50">Were these results helpful?</span>
            <button
              type="button"
              aria-label="Yes, these results were helpful"
              onClick={() => {
                setFeedbackSentFor(q); // optimistic — never block on the network
                void fetch("/api/feedback", {
                  method:  "POST",
                  headers: { "Content-Type": "application/json" },
                  body:    JSON.stringify({ surface: "txn_search", verdict: "up", context: q.slice(0, 200) }),
                }).catch(() => {});
              }}
              className="p-1.5 min-w-[32px] min-h-[32px] flex items-center justify-center rounded-lg text-gray-400 dark:text-ink-50/50 hover:text-brand-green dark:hover:text-mint hover:bg-brand-green/10 dark:hover:bg-pine/15 transition-colors"
            >
              👍
            </button>
            <button
              type="button"
              aria-label="No, these results were not helpful"
              onClick={() => {
                setFeedbackSentFor(q);
                void fetch("/api/feedback", {
                  method:  "POST",
                  headers: { "Content-Type": "application/json" },
                  body:    JSON.stringify({ surface: "txn_search", verdict: "down", context: q.slice(0, 200) }),
                }).catch(() => {});
              }}
              className="p-1.5 min-w-[32px] min-h-[32px] flex items-center justify-center rounded-lg text-gray-400 dark:text-ink-50/50 hover:text-rose-500 hover:bg-rose-50 dark:hover:bg-rose-950/30 transition-colors"
            >
              👎
            </button>
          </>
        )}
      </div>
    </Card>
  );
}
