"use client";

/**
 * Coach-dashboard budget-method UI (Sprints 1–2) —
 *   • SetupStatusBadge — the 5-state setup/status chip on every client row.
 *   • ThreeBucketBar — fixed (teal) / day-to-day (amber) / sinking funds
 *     (coral) allocation bar, shown only for clients on the three-bucket
 *     method. These colors are method-specific — don't reuse them elsewhere.
 *   • ZeroBasedMiniBars — top-3 group spend-vs-budget bars for zero-based
 *     clients (semantic colors: emerald under / amber near / rose over).
 *   • FiftyThirtyTwentyMiniRings — three mini target-vs-actual rings for
 *     50/30/20 clients, with a badge on the largest off-target delta.
 *   • ClientBudgetDetailPanel — the inline accordion under a selected card:
 *     header, alert chip, method-specific detail (Plan Ahead columns OR the
 *     zero-based category list), the budget-method override editor, recent
 *     session notes + add-note form, and the AI "Session prep" slide-over.
 *   • Setup nudge button for clients who haven't finished setup.
 */

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { fmtCentsRound } from "@/lib/format";
import AIUnavailableCard from "@/components/errors/AIUnavailableCard";
import Alert from "@/components/ui/Alert";
import type {
  ClientBudgetMethodUpdateResponse,
  ClientBudgetSetupResponse,
  ClientBudgetSummaryResponse,
  CoachMethodologySettingsResponse,
  CustomColorRampWire,
  CustomTargetTypeWire,
  SessionPrepResponse,
  SetupNudgeResponse,
} from "@/schemas/api/responses";

const METHOD_LABEL: Record<string, string> = {
  plan_ahead:          "Three Buckets",
  zero_based:          "Zero-based",
  fifty_thirty_twenty: "50/30/20",
  custom:              "Custom",
  pay_yourself_first:  "Pay Yourself First",
  envelope:            "Envelopes",
};

// ── Status badge ─────────────────────────────────────────────────────────────

const STATUS_STYLE: Record<ClientBudgetSummaryResponse["status"], string> = {
  not_started:     "bg-stone-100 text-gray-600 dark:bg-ink-750 dark:text-ink-50/80",
  in_progress:     "bg-stone-100 text-gray-600 dark:bg-ink-750 dark:text-ink-50/80",
  on_track:        "bg-emerald-100 text-emerald-700",
  over_budget:     "bg-rose-100 text-rose-700",
  needs_attention: "bg-amber-100 text-amber-700",
};

const STATUS_LABEL: Record<ClientBudgetSummaryResponse["status"], string> = {
  not_started:     "Awaiting setup",
  in_progress:     "Setup in progress",
  on_track:        "On track",
  over_budget:     "Over budget",
  needs_attention: "Needs attention",
};

export function SetupStatusBadge({ summary }: { summary: ClientBudgetSummaryResponse | null }) {
  const status = summary?.status ?? "not_started";
  return (
    <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-semibold ${STATUS_STYLE[status]}`}>
      {STATUS_LABEL[status]}
    </span>
  );
}

// ── Three-bucket bar ─────────────────────────────────────────────────────────

export function ThreeBucketBar({ summary }: { summary: ClientBudgetSummaryResponse }) {
  const pa = summary.planAhead;
  if (!pa) return null;
  const total = pa.fixedTotalCents + pa.daytodayBudgetCents + pa.sinkingTotalCents;
  if (total <= 0) return null;
  const pct = (cents: number) => `${Math.max(2, Math.round((cents / total) * 100))}%`;
  return (
    <div
      className="flex h-2 rounded-full overflow-hidden w-full max-w-[180px]"
      role="img"
      aria-label={`Fixed bills ${fmtCentsRound(pa.fixedTotalCents)}, day-to-day ${fmtCentsRound(pa.daytodayBudgetCents)}, sinking funds ${fmtCentsRound(pa.sinkingTotalCents)}`}
      title={`Fixed ${fmtCentsRound(pa.fixedTotalCents)} · Day-to-day ${fmtCentsRound(pa.daytodayBudgetCents)} · Sinking ${fmtCentsRound(pa.sinkingTotalCents)}`}
    >
      <div className="bg-teal-500"  style={{ width: pct(pa.fixedTotalCents) }} />
      <div className="bg-amber-400" style={{ width: pct(pa.daytodayBudgetCents) }} />
      <div className="bg-rose-400"  style={{ width: pct(pa.sinkingTotalCents) }} />
    </div>
  );
}

// ── Zero-based mini-bars ─────────────────────────────────────────────────────

function spendBarColor(spent: number, budget: number): string {
  if (budget <= 0) return "bg-stone-300 dark:bg-ink-700";
  const ratio = spent / budget;
  if (ratio > 1)    return "bg-rose-500";
  if (ratio >= 0.8) return "bg-amber-400";
  return "bg-emerald-500";
}

/** Top-3 spending groups for a zero-based client — one labeled
 *  spend-vs-budget bar per group. Semantic status colors, not the
 *  three-bucket palette (that one is Plan Ahead-only by contract). */
export function ZeroBasedMiniBars({ summary }: { summary: ClientBudgetSummaryResponse }) {
  const zb = summary.zeroBased;
  if (!zb || zb.topGroups.length === 0) return null;
  return (
    <div className="flex items-center gap-3 w-full max-w-[260px]">
      {zb.topGroups.map((g) => {
        const pct = g.budgetCents > 0 ? Math.min(100, Math.round((g.spentCents / g.budgetCents) * 100)) : 0;
        return (
          <div key={g.group} className="flex-1 min-w-0" title={`${g.group}: ${fmtCentsRound(g.spentCents)} of ${fmtCentsRound(g.budgetCents)}`}>
            <div className="h-2 rounded-full bg-stone-200 dark:bg-ink-700 overflow-hidden" role="img" aria-label={`${g.group} ${fmtCentsRound(g.spentCents)} of ${fmtCentsRound(g.budgetCents)}`}>
              <div className={`h-full ${spendBarColor(g.spentCents, g.budgetCents)}`} style={{ width: `${Math.max(4, pct)}%` }} />
            </div>
            <span className="block text-[10px] font-semibold text-gray-400 dark:text-ink-50/45 truncate mt-0.5">{g.group}</span>
          </div>
        );
      })}
    </div>
  );
}

// ── 50/30/20 mini rings ──────────────────────────────────────────────────────

type FttBucket = "needs" | "wants" | "savings";
const FTT_LABEL: Record<FttBucket, string> = {
  needs:   "Needs",
  wants:   "Wants",
  savings: "Savings",
};

function ringStroke(actualPct: number | null, targetPct: number): string {
  if (actualPct === null || targetPct <= 0) return "stroke-stone-300 dark:stroke-ink-700";
  const ratio = actualPct / targetPct;
  if (ratio > 1.1)  return "stroke-rose-500";
  if (ratio >= 0.9) return "stroke-amber-400";
  return "stroke-emerald-500";
}

/** Three mini actual-vs-target rings for a 50/30/20 client — replaces the
 *  three-bucket bar on the roster card. Semantic status colors, not the
 *  Plan Ahead bucket palette (that one is method-specific by contract). */
export function FiftyThirtyTwentyMiniRings({ summary }: { summary: ClientBudgetSummaryResponse }) {
  const ftt = summary.fiftyThirtyTwenty;
  if (!ftt) return null;
  const R = 13;
  const C = 2 * Math.PI * R;
  const rows = [
    { bucket: "needs" as const,   target: ftt.needsTargetPct,   actual: ftt.needsActualPct },
    { bucket: "wants" as const,   target: ftt.wantsTargetPct,   actual: ftt.wantsActualPct },
    { bucket: "savings" as const, target: ftt.savingsTargetPct, actual: ftt.savingsActualPct },
  ];
  return (
    <div className="flex items-center gap-3">
      {rows.map(({ bucket, target, actual }) => {
        const fill = actual !== null && target > 0 ? Math.min(1, actual / target) : 0;
        return (
          <div key={bucket} className="flex items-center gap-1" title={`${FTT_LABEL[bucket]}: ${actual !== null ? `${actual}%` : "—"} of a ${target}% target`}>
            <svg
              viewBox="0 0 32 32"
              className="h-8 w-8"
              role="img"
              aria-label={`${FTT_LABEL[bucket]} ${actual !== null ? `${actual} percent` : "no data"} of a ${target} percent target`}
            >
              <circle cx="16" cy="16" r={R} fill="none" strokeWidth="4" className="stroke-stone-200 dark:stroke-ink-700" />
              <circle
                cx="16" cy="16" r={R} fill="none" strokeWidth="4" strokeLinecap="round"
                className={ringStroke(actual, target)}
                strokeDasharray={C}
                strokeDashoffset={C * (1 - fill)}
                transform="rotate(-90 16 16)"
              />
            </svg>
            <span className="text-[10px] font-semibold text-gray-400 dark:text-ink-50/45">{FTT_LABEL[bucket]}</span>
          </div>
        );
      })}
      {ftt.mostOffTargetBucket && (
        <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-semibold bg-stone-100 text-gray-600 dark:bg-ink-750 dark:text-ink-50/80">
          {FTT_LABEL[ftt.mostOffTargetBucket]} most off target
        </span>
      )}
    </div>
  );
}

// ── Pay Yourself First bar ───────────────────────────────────────────────────

/** Single prominent bar for a PYF client: the savings target chip + a
 *  spent-vs-available progress bar (semantic status colors), with badges on
 *  open flags / missing transfer. */
export function PayYourselfFirstBar({ summary }: { summary: ClientBudgetSummaryResponse }) {
  const pyf = summary.payYourselfFirst;
  if (!pyf) return null;
  const available = pyf.availableToSpendCents;
  const pct = available > 0 ? Math.min(100, Math.round((pyf.spentThisMonthCents / available) * 100)) : 0;
  return (
    <div className="flex items-center gap-3 w-full max-w-[320px]">
      <span
        className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-semibold bg-emerald-100 text-emerald-700 whitespace-nowrap"
        title={`Savings target ${fmtCentsRound(pyf.savingsTargetCents)}/mo${pyf.savingsTargetPct !== null ? ` (${pyf.savingsTargetPct}% of income)` : ""}${pyf.savingsTransferDetected ? " · transfer recorded" : ""}`}
      >
        Savings {fmtCentsRound(pyf.savingsTargetCents)}{pyf.savingsTransferDetected ? " ✓" : ""}
      </span>
      <div className="flex-1 min-w-0" title={`Spent ${fmtCentsRound(pyf.spentThisMonthCents)} of ${fmtCentsRound(available)} available`}>
        <div
          className="h-2 rounded-full bg-stone-200 dark:bg-ink-700 overflow-hidden"
          role="img"
          aria-label={`Spent ${fmtCentsRound(pyf.spentThisMonthCents)} of ${fmtCentsRound(available)} available`}
        >
          <div className={`h-full ${spendBarColor(pyf.spentThisMonthCents, available)}`} style={{ width: `${Math.max(4, pct)}%` }} />
        </div>
        <span className="block text-[10px] font-semibold text-gray-400 dark:text-ink-50/45 truncate mt-0.5">
          Spent {fmtCentsRound(pyf.spentThisMonthCents)} of {fmtCentsRound(available)} available
        </span>
      </div>
      {pyf.flaggedTransactionsCount > 0 && (
        <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-semibold bg-amber-100 text-amber-700 whitespace-nowrap">
          ⚑ {pyf.flaggedTransactionsCount} flagged
        </span>
      )}
    </div>
  );
}

// ── Envelope mini-bars ───────────────────────────────────────────────────────

/** Top-3 envelopes (largest funded first) for an envelope client — one
 *  spend-vs-available bar per envelope (semantic status colors), plus chips
 *  for over-budget envelopes and a negative total carry (strict semantics —
 *  a deficit follows the client in). */
export function EnvelopeMiniBars({ summary }: { summary: ClientBudgetSummaryResponse }) {
  const ev = summary.envelope;
  if (!ev || ev.topEnvelopes.length === 0) return null;
  return (
    <div className="flex flex-wrap items-center gap-3 w-full max-w-[320px]">
      {ev.topEnvelopes.map((e) => {
        const pct = e.availableCents > 0 ? Math.min(100, Math.round((e.spentCents / e.availableCents) * 100)) : 100;
        return (
          <div key={e.name} className="flex-1 min-w-[60px]" title={`${e.name}: ${fmtCentsRound(e.spentCents)} of ${fmtCentsRound(e.availableCents)} available`}>
            <div className="h-2 rounded-full bg-stone-200 dark:bg-ink-700 overflow-hidden" role="img" aria-label={`${e.name} ${fmtCentsRound(e.spentCents)} of ${fmtCentsRound(e.availableCents)} available`}>
              <div className={`h-full ${spendBarColor(e.spentCents, e.availableCents)}`} style={{ width: `${Math.max(4, pct)}%` }} />
            </div>
            <span className="block text-[10px] font-semibold text-gray-400 dark:text-ink-50/45 truncate mt-0.5">{e.name}</span>
          </div>
        );
      })}
      {ev.envelopesOverBudget > 0 && (
        <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-semibold bg-rose-100 text-rose-700 whitespace-nowrap">
          {ev.envelopesOverBudget} over
        </span>
      )}
      {ev.carryInTotalCents < 0 && (
        <span
          className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-semibold bg-amber-100 text-amber-700 whitespace-nowrap"
          title={`Net ${fmtCentsRound(Math.abs(ev.carryInTotalCents))} overspend carried into this month`}
        >
          −{fmtCentsRound(Math.abs(ev.carryInTotalCents))} carried in
        </span>
      )}
    </div>
  );
}

// ── Custom mini-cards ────────────────────────────────────────────────────────

/** Design-system ramp → Tailwind families (matches the custom builder). */
const CUSTOM_RAMP_DOT: Record<CustomColorRampWire, string> = {
  teal:   "bg-teal-500",
  amber:  "bg-amber-500",
  coral:  "bg-rose-400",
  purple: "bg-purple-500",
  pink:   "bg-pink-500",
  blue:   "bg-sky-500",
  green:  "bg-emerald-500",
  gray:   "bg-stone-400",
};

/** Top-3 buckets (largest target $ first) for a custom-method client, plus a
 *  status chip on the largest delta from target. Bucket names are the
 *  coach's own. */
export function CustomMiniCards({ summary }: { summary: ClientBudgetSummaryResponse }) {
  const cu = summary.custom;
  if (!cu || cu.topBuckets.length === 0) return null;
  return (
    <div className="flex flex-wrap items-center gap-2">
      {cu.topBuckets.map((b) => {
        const over = b.targetCents !== null && b.actualCents > b.targetCents;
        return (
          <span
            key={b.name}
            className="inline-flex items-center gap-1.5 px-2 py-1 rounded-lg text-[10px] font-semibold bg-stone-100 text-gray-600 dark:bg-ink-750 dark:text-ink-50/80"
            title={`${b.name}: ${fmtCentsRound(b.actualCents)}${b.targetCents !== null ? ` of ${fmtCentsRound(b.targetCents)}` : ""}`}
          >
            <span className={`h-2 w-2 rounded-full ${CUSTOM_RAMP_DOT[b.colorRamp]}`} aria-hidden />
            <span className="truncate max-w-[80px]">{b.name}</span>
            <span className={over ? "text-rose-600 dark:text-rose-400" : undefined}>{fmtCentsRound(b.actualCents)}</span>
          </span>
        );
      })}
      {cu.mostOffTargetBucket && (
        <span
          className={`inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-semibold ${
            cu.mostOffTargetBucket.deltaCents > 0 ? "bg-rose-100 text-rose-700" : "bg-stone-100 text-gray-600 dark:bg-ink-750 dark:text-ink-50/80"
          }`}
        >
          {cu.mostOffTargetBucket.name} most off target
        </span>
      )}
    </div>
  );
}

// ── Setup nudge ──────────────────────────────────────────────────────────────

export function SetupNudgeButton({ clientId }: { clientId: string }) {
  const [state, setState] = useState<"idle" | "sending" | "sent" | "cooldown">("idle");

  async function send() {
    setState("sending");
    try {
      const res = await fetch(`/api/coach/clients/${clientId}/nudge`, { method: "POST" });
      if (!res.ok) {
        toast.error("Couldn't send the nudge. Please try again.");
        setState("idle");
        return;
      }
      const body = (await res.json()) as SetupNudgeResponse;
      if (body.sent) {
        toast.success("Setup reminder sent");
        setState("sent");
      } else {
        setState("cooldown");
      }
    } catch {
      toast.error("Couldn't reach the server. Please try again.");
      setState("idle");
    }
  }

  if (state === "sent" || state === "cooldown") {
    return (
      <span className="text-xs font-semibold text-gray-400 dark:text-ink-50/45" title="One nudge per client every 3 days">
        Nudge sent recently
      </span>
    );
  }
  return (
    <button
      type="button"
      onClick={send}
      disabled={state === "sending"}
      className="text-xs font-semibold text-amber-700 dark:text-brand-gold-light hover:underline disabled:opacity-50 min-h-[32px]"
      title="Email a reminder to finish budget setup"
    >
      {state === "sending" ? "Sending…" : "Send setup nudge"}
    </button>
  );
}

// ── Detail accordion panel ───────────────────────────────────────────────────

export function ClientBudgetDetailPanel({
  clientId,
  clientName,
  summary,
}: {
  clientId: string;
  clientName: string | null;
  summary: ClientBudgetSummaryResponse;
}) {
  const [detail, setDetail] = useState<ClientBudgetSetupResponse | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [prepOpen, setPrepOpen] = useState(false);
  const [noteText, setNoteText] = useState("");
  const [noteSaving, setNoteSaving] = useState(false);
  const [detailVersion, setDetailVersion] = useState(0);

  useEffect(() => {
    let cancelled = false;
    fetch(`/api/coach/clients/${clientId}/budget-setup`)
      .then((r) => (r.ok ? (r.json() as Promise<ClientBudgetSetupResponse>) : Promise.reject(new Error(String(r.status)))))
      .then((d) => { if (!cancelled) setDetail(d); })
      .catch(() => { if (!cancelled) setLoadFailed(true); });
    return () => { cancelled = true; };
  }, [clientId, detailVersion]);

  async function saveNote() {
    const note = noteText.trim();
    if (!note) return;
    setNoteSaving(true);
    try {
      const res = await fetch(`/api/coach/clients/${clientId}/notes`, {
        method:  "POST",
        headers: { "Content-Type": "application/json" },
        body:    JSON.stringify({ note }),
      });
      if (!res.ok) {
        toast.error("Couldn't save the note. Please try again.");
        return;
      }
      toast.success("Note saved");
      setNoteText("");
      // Refresh the recent-notes list inline.
      const refreshed = await fetch(`/api/coach/clients/${clientId}/budget-setup`);
      if (refreshed.ok) setDetail((await refreshed.json()) as ClientBudgetSetupResponse);
    } catch {
      toast.error("Couldn't reach the server. Please try again.");
    } finally {
      setNoteSaving(false);
    }
  }

  const pa = detail?.planAhead;
  const zb = detail?.zeroBased;
  const ftt = detail?.fiftyThirtyTwenty;
  const cu = detail?.custom;
  const pyf = detail?.payYourselfFirst;
  const ev = detail?.envelope;
  const alert = summary.status === "over_budget" || summary.status === "needs_attention";

  return (
    <div className="bg-stone-50 dark:bg-ink-750 rounded-2xl border border-stone-200/70 dark:border-white/8 p-5 mt-1">
      {/* Header */}
      <div className="flex flex-wrap items-center gap-3 mb-4">
        <div className="h-10 w-10 rounded-full bg-brand-green/10 dark:bg-emerald-400/10 flex items-center justify-center text-sm font-bold text-brand-green dark:text-emerald-400" aria-hidden>
          {(clientName ?? "?").slice(0, 1).toUpperCase()}
        </div>
        <div className="min-w-0">
          <p className="text-sm font-semibold text-brand-black dark:text-ink-50">{clientName ?? "(no name set)"}</p>
          <p className="text-xs text-gray-500 dark:text-ink-50/65">
            {detail?.monthlyIncomeCents != null && `Take-home ${fmtCentsRound(detail.monthlyIncomeCents)}/mo · `}
            {summary.setupCompletedAt
              ? `Setup completed ${new Date(summary.setupCompletedAt).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" })}`
              : "Setup not complete"}
          </p>
        </div>
        <div className="ml-auto flex items-center gap-2">
          {alert && (
            <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-semibold ${STATUS_STYLE[summary.status]}`}>
              {STATUS_LABEL[summary.status]}
            </span>
          )}
          <button
            type="button"
            onClick={() => setPrepOpen(true)}
            className="px-3 py-1.5 rounded-xl bg-brand-green dark:bg-pine-deep text-white text-xs font-semibold hover:opacity-90 min-h-[36px]"
          >
            Session prep
          </button>
          <Link
            href={`/coach/clients/${clientId}`}
            className="px-3 py-1.5 rounded-xl border border-stone-200 dark:border-white/8 text-xs font-semibold text-gray-600 dark:text-ink-50/80 hover:border-brand-green min-h-[36px] inline-flex items-center"
          >
            Message
          </Link>
        </div>
      </div>

      {loadFailed && (
        <p className="text-sm text-gray-500 dark:text-ink-50/65">Couldn&apos;t load this client&apos;s plan. Try again in a moment.</p>
      )}

      {!detail && !loadFailed && (
        <div className="grid sm:grid-cols-2 gap-4" role="status" aria-label="Loading plan details">
          {[0, 1].map((i) => (
            <div key={i} className="h-36 rounded-xl bg-stone-200/60 dark:bg-ink-700 animate-pulse" style={{ animationDelay: `${i * 80}ms` }} />
          ))}
        </div>
      )}

      {pa && (
        <div className="grid sm:grid-cols-2 gap-4 mb-4">
          {/* Fixed bills */}
          <div className="bg-white dark:bg-ink-800 rounded-xl p-4">
            <p className="text-xs font-semibold text-gray-500 dark:text-ink-50/65 uppercase tracking-wider mb-2">
              Fixed bills · {fmtCentsRound(pa.fixedTotalCents)}/mo
            </p>
            {pa.fixedBills.length === 0 ? (
              <p className="text-sm text-gray-500 dark:text-ink-50/65">None recorded.</p>
            ) : (
              <ul className="space-y-1.5">
                {pa.fixedBills.map((b, i) => (
                  <li key={`${b.merchantName}-${i}`} className="flex items-center justify-between text-sm">
                    <span className="text-brand-black dark:text-ink-50 truncate">
                      {b.merchantName}
                      {b.dueDay !== null && <span className="text-xs text-gray-400 dark:text-ink-50/45"> · day {b.dueDay}</span>}
                    </span>
                    <span className="font-semibold text-brand-black dark:text-ink-50">{fmtCentsRound(b.amountCents)}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>

          {/* Sinking funds */}
          <div className="bg-white dark:bg-ink-800 rounded-xl p-4">
            <p className="text-xs font-semibold text-gray-500 dark:text-ink-50/65 uppercase tracking-wider mb-2">
              Sinking funds · {fmtCentsRound(pa.sinkingTotalCents)}/mo
            </p>
            {pa.sinkingFunds.length === 0 ? (
              <p className="text-sm text-gray-500 dark:text-ink-50/65">None recorded.</p>
            ) : (
              <ul className="space-y-1.5">
                {pa.sinkingFunds.map((f, i) => (
                  <li key={`${f.name}-${i}`} className="flex items-center justify-between text-sm">
                    <span className="text-brand-black dark:text-ink-50 truncate">{f.name}</span>
                    <span className="text-xs text-gray-500 dark:text-ink-50/65">
                      {fmtCentsRound(f.monthlyContributionCents)}/mo · {fmtCentsRound(f.savedToDateCents)} of {fmtCentsRound(f.annualTargetCents)}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}

      {pa && (
        <p className="text-sm text-gray-500 dark:text-ink-50/65 mb-4">
          Day-to-day:{" "}
          <strong className={pa.daytodayActualCents > pa.daytodayBudgetCents ? "text-rose-600" : "text-brand-black dark:text-ink-50"}>
            {fmtCentsRound(pa.daytodayActualCents)}
          </strong>{" "}
          of {fmtCentsRound(pa.daytodayBudgetCents)} this month
          {pa.remainderCents !== null && <> · {pa.remainderCents >= 0 ? "left over" : "over-allocated"} {fmtCentsRound(Math.abs(pa.remainderCents))}/mo</>}
        </p>
      )}

      {/* Zero-based detail: category list grouped, budget vs actual */}
      {zb && (
        <div className="bg-white dark:bg-ink-800 rounded-xl p-4 mb-4">
          <p className="text-xs font-semibold text-gray-500 dark:text-ink-50/65 uppercase tracking-wider mb-2">
            Categories · {fmtCentsRound(zb.incomeAssignedCents)}/mo assigned
            {zb.categoriesOverBudget > 0 && (
              <span className="ml-2 normal-case tracking-normal inline-flex items-center px-2 py-0.5 rounded-full text-xs font-semibold bg-rose-100 text-rose-700">
                {zb.categoriesOverBudget} over budget
              </span>
            )}
          </p>
          {zb.categories.length === 0 ? (
            <p className="text-sm text-gray-500 dark:text-ink-50/65">None recorded.</p>
          ) : (
            <ul className="space-y-1.5 max-h-72 overflow-y-auto pr-1">
              {zb.categories.map((c) => (
                <li key={c.id} className="flex items-center gap-3 text-sm">
                  <span className="flex-1 min-w-0 text-brand-black dark:text-ink-50 truncate">
                    {c.name}
                    <span className="text-xs text-gray-400 dark:text-ink-50/45"> · {c.group}</span>
                  </span>
                  <span className={`font-semibold ${c.spentCents > c.budgetCents ? "text-rose-600" : "text-brand-black dark:text-ink-50"}`}>
                    {fmtCentsRound(c.spentCents)}
                  </span>
                  <span className="text-xs text-gray-500 dark:text-ink-50/65 w-20 text-right">of {fmtCentsRound(c.budgetCents)}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {/* 50/30/20 detail: per-bucket actual vs target (targets derived from income) */}
      {ftt && (
        <div className="bg-white dark:bg-ink-800 rounded-xl p-4 mb-4">
          <p className="text-xs font-semibold text-gray-500 dark:text-ink-50/65 uppercase tracking-wider mb-2">
            Needs / wants / savings split
            {ftt.unmappedCount > 0 && (
              <span className="ml-2 normal-case tracking-normal inline-flex items-center px-2 py-0.5 rounded-full text-xs font-semibold bg-stone-100 text-gray-600 dark:bg-ink-750 dark:text-ink-50/80">
                {ftt.unmappedCount} unsorted
              </span>
            )}
          </p>
          <ul className="space-y-1.5">
            {ftt.buckets.map((b) => (
              <li key={b.bucket} className="flex items-center gap-3 text-sm">
                <span className="flex-1 min-w-0 text-brand-black dark:text-ink-50 truncate">
                  {FTT_LABEL[b.bucket]}
                  <span className="text-xs text-gray-400 dark:text-ink-50/45"> · target {b.targetPct}%</span>
                </span>
                <span className={`font-semibold ${b.targetCents !== null && b.actualCents > b.targetCents ? "text-rose-600" : "text-brand-black dark:text-ink-50"}`}>
                  {fmtCentsRound(b.actualCents)}
                  {b.actualPct !== null && <span className="font-normal text-xs text-gray-500 dark:text-ink-50/65"> ({b.actualPct}%)</span>}
                </span>
                <span className="text-xs text-gray-500 dark:text-ink-50/65 w-24 text-right">
                  {b.targetCents !== null ? `of ${fmtCentsRound(b.targetCents)}` : "—"}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* PYF detail: income/target/available breakdown, transfer status, and
          the flagged-transaction agenda (Sprint 6) */}
      {pyf && (
        <PayYourselfFirstDetailSection
          clientId={clientId}
          clientName={clientName}
          pyf={pyf}
          monthlyIncomeCents={detail?.monthlyIncomeCents ?? null}
          onUpdated={() => setDetailVersion((v) => v + 1)}
        />
      )}

      {/* Envelope detail: per-envelope funded / carry / spent / remaining —
          all derived live, strict carry semantics (Sprint 7) */}
      {ev && (
        <div className="bg-white dark:bg-ink-800 rounded-xl p-4 mb-4">
          <p className="text-xs font-semibold text-gray-500 dark:text-ink-50/65 uppercase tracking-wider mb-2">
            Envelopes · {fmtCentsRound(ev.fundedTotalCents)}/mo funded
            {ev.carryInTotalCents !== 0 && (
              <span className={`ml-2 normal-case tracking-normal inline-flex items-center px-2 py-0.5 rounded-full text-xs font-semibold ${
                ev.carryInTotalCents < 0 ? "bg-amber-100 text-amber-700" : "bg-emerald-100 text-emerald-700"
              }`}>
                {ev.carryInTotalCents < 0 ? "−" : "+"}{fmtCentsRound(Math.abs(ev.carryInTotalCents))} carried in
              </span>
            )}
            {ev.unmappedCount > 0 && (
              <span className="ml-2 normal-case tracking-normal inline-flex items-center px-2 py-0.5 rounded-full text-xs font-semibold bg-stone-100 text-gray-600 dark:bg-ink-750 dark:text-ink-50/80">
                {ev.unmappedCount} unsorted
              </span>
            )}
          </p>
          {ev.envelopes.length === 0 ? (
            <p className="text-sm text-gray-500 dark:text-ink-50/65">None recorded.</p>
          ) : (
            <ul className="space-y-1.5 max-h-72 overflow-y-auto pr-1">
              {ev.envelopes.map((e) => (
                <li key={e.id} className="flex items-center gap-3 text-sm">
                  <span className="flex-1 min-w-0 text-brand-black dark:text-ink-50 truncate">
                    {e.name}
                    {e.carryInCents !== 0 && (
                      <span className={`text-xs ${e.carryInCents < 0 ? "text-rose-600 dark:text-rose-400" : "text-emerald-700 dark:text-emerald-400"}`}>
                        {" "}· {e.carryInCents < 0 ? "−" : "+"}{fmtCentsRound(Math.abs(e.carryInCents))} carry
                      </span>
                    )}
                  </span>
                  <span className={`font-semibold ${e.spentCents > e.availableCents ? "text-rose-600" : "text-brand-black dark:text-ink-50"}`}>
                    {fmtCentsRound(e.spentCents)}
                  </span>
                  <span className="text-xs text-gray-500 dark:text-ink-50/65 w-24 text-right">
                    of {fmtCentsRound(e.availableCents)}
                  </span>
                </li>
              ))}
            </ul>
          )}
          <p className="text-sm text-gray-500 dark:text-ink-50/65 mt-3">
            Spent {fmtCentsRound(ev.spentThisMonthCents)} this month ·{" "}
            <strong className={ev.remainingTotalCents < 0 ? "text-rose-600" : "text-brand-black dark:text-ink-50"}>
              {fmtCentsRound(ev.remainingTotalCents)}
            </strong>{" "}
            remaining across envelopes
          </p>
        </div>
      )}

      {/* Custom detail: snapshot buckets with target vs actual + per-client
          template override (Sprint 4) */}
      {cu && (
        <CustomDetailSection
          clientId={clientId}
          custom={cu}
          onUpdated={() => setDetailVersion((v) => v + 1)}
        />
      )}

      {/* Budget method row + override editor */}
      {detail && (
        <BudgetMethodEditor
          clientId={clientId}
          detail={detail}
          setupComplete={summary.setupComplete}
          onUpdated={() => setDetailVersion((v) => v + 1)}
        />
      )}

      {/* Recent session notes */}
      {detail && (
        <div className="bg-white dark:bg-ink-800 rounded-xl p-4">
          <p className="text-xs font-semibold text-gray-500 dark:text-ink-50/65 uppercase tracking-wider mb-2">Recent session notes</p>
          {detail.recentSessionNotes.length === 0 ? (
            <p className="text-sm text-gray-500 dark:text-ink-50/65 mb-3">No notes yet.</p>
          ) : (
            <ul className="space-y-2 mb-3">
              {detail.recentSessionNotes.map((n, i) => (
                <li key={`${n.date}-${i}`} className="text-sm">
                  <span className="text-xs font-semibold text-gray-400 dark:text-ink-50/45 mr-2">{n.date}</span>
                  <span className="text-brand-black dark:text-ink-50">{n.text.length > 200 ? `${n.text.slice(0, 200)}…` : n.text}</span>
                </li>
              ))}
            </ul>
          )}
          <div className="flex gap-2">
            <label htmlFor={`add-note-${clientId}`} className="sr-only">Add session note</label>
            <input
              id={`add-note-${clientId}`}
              placeholder="Add a session note…"
              value={noteText}
              onChange={(e) => setNoteText(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void saveNote(); } }}
              className="flex-1 px-3 py-2 border border-stone-200 dark:border-white/5 rounded-xl text-sm text-brand-black dark:text-ink-50 dark:bg-ink-750 focus:outline-none focus:ring-2 focus:ring-brand-green"
            />
            <button
              type="button"
              onClick={() => void saveNote()}
              disabled={noteSaving || !noteText.trim()}
              className="px-4 py-2 rounded-xl bg-brand-green dark:bg-pine-deep text-white text-xs font-semibold hover:opacity-90 disabled:opacity-50 min-h-[40px]"
            >
              {noteSaving ? "Saving…" : "Save"}
            </button>
          </div>
        </div>
      )}

      {prepOpen && <SessionPrepSlideOver clientId={clientId} clientName={clientName} onClose={() => setPrepOpen(false)} />}
    </div>
  );
}

// ── Pay Yourself First detail ────────────────────────────────────────────────

type PyfDetail = NonNullable<ClientBudgetSetupResponse["payYourselfFirst"]>;

const PYF_TRANSFER_COPY: Record<PyfDetail["transferStatus"], string> = {
  detected:     "Transfer recorded",
  // 'partial' is rendered with the running total below; this is the fallback
  // when the additive savedCents field is absent (older payload).
  partial:      "Saving in progress this month",
  not_detected: "Transfer not recorded yet",
  untrackable:  "Transfer status unknown — no savings account connected",
};

function PayYourselfFirstDetailSection({
  clientId,
  clientName,
  pyf,
  monthlyIncomeCents,
  onUpdated,
}: {
  clientId: string;
  clientName: string | null;
  pyf: PyfDetail;
  monthlyIncomeCents: number | null;
  onUpdated: () => void;
}) {
  const [reviewing, setReviewing] = useState<string | null>(null);

  async function markReviewed(transactionId: string) {
    setReviewing(transactionId);
    try {
      const res = await fetch(`/api/coach/clients/${clientId}/pyf-flag-review`, {
        method:  "POST",
        headers: { "Content-Type": "application/json" },
        body:    JSON.stringify({ transactionId }),
      });
      if (!res.ok) {
        toast.error("Couldn't mark that flag reviewed. Please try again.");
        return;
      }
      toast.success("Marked reviewed");
      onUpdated();
    } catch {
      toast.error("Couldn't reach the server. Please try again.");
    } finally {
      setReviewing(null);
    }
  }

  return (
    <div className="bg-white dark:bg-ink-800 rounded-xl p-4 mb-4">
      <p className="text-xs font-semibold text-gray-500 dark:text-ink-50/65 uppercase tracking-wider mb-2">
        Pay Yourself First
      </p>

      {/* Income / savings / available breakdown */}
      <ul className="space-y-1.5 mb-3">
        <li className="flex items-center justify-between text-sm">
          <span className="text-brand-black dark:text-ink-50">Monthly income</span>
          <span className="font-semibold text-brand-black dark:text-ink-50 tabular-nums">
            {monthlyIncomeCents !== null ? fmtCentsRound(monthlyIncomeCents) : "—"}
          </span>
        </li>
        <li className="flex items-center justify-between text-sm">
          <span className="text-brand-black dark:text-ink-50">
            Savings target
            {pyf.savingsTargetPct !== null && (
              <span className="text-xs text-gray-400 dark:text-ink-50/45"> · {pyf.savingsTargetPct}% of income</span>
            )}
          </span>
          <span className="font-semibold text-emerald-700 dark:text-emerald-400 tabular-nums">
            {fmtCentsRound(pyf.savingsTargetCents)}
          </span>
        </li>
        <li className="flex items-center justify-between text-sm">
          <span className="text-brand-black dark:text-ink-50">Available to spend</span>
          <span className="font-semibold text-brand-black dark:text-ink-50 tabular-nums">
            {fmtCentsRound(pyf.availableToSpendCents)}
          </span>
        </li>
        <li className="flex items-center justify-between text-sm">
          <span className="text-brand-black dark:text-ink-50">Spent this month</span>
          <span className={`font-semibold tabular-nums ${pyf.spentThisMonthCents > pyf.availableToSpendCents ? "text-rose-600" : "text-brand-black dark:text-ink-50"}`}>
            {fmtCentsRound(pyf.spentThisMonthCents)}
          </span>
        </li>
      </ul>

      {/* Savings-transfer status */}
      <p className={`text-sm mb-3 ${
        pyf.transferStatus === "detected"
          ? "text-emerald-700 dark:text-emerald-400"
          : "text-gray-500 dark:text-ink-50/65"
      }`}>
        {pyf.transferStatus === "detected" ? "✓ " : ""}
        {pyf.transferStatus === "partial" && pyf.transferSavedCents != null
          ? `${fmtCentsRound(pyf.transferSavedCents)} of ${fmtCentsRound(pyf.savingsTargetCents)} saved so far`
          : PYF_TRANSFER_COPY[pyf.transferStatus]}
        {pyf.transferStatus === "detected" && pyf.transferDetectedDate ? ` — ${pyf.transferDetectedDate}` : ""}
      </p>

      {/* Coaching cue: consistent saver, ready for more structure */}
      {pyf.upgradeCue && (
        <Alert variant="success" className="mb-3">
          {clientName ?? "This client"} has saved consistently for 2 months on Pay Yourself
          First. This may be a good time to introduce a more structured method.
        </Alert>
      )}

      {/* Flagged transactions — the coach's agenda items */}
      {pyf.flaggedTransactions.length > 0 && (
        <div>
          <p className="text-xs font-semibold text-gray-500 dark:text-ink-50/65 uppercase tracking-wider mb-2">
            Flagged for review · {pyf.flaggedTransactions.length}
          </p>
          <ul className="space-y-1.5">
            {pyf.flaggedTransactions.map((f) => (
              <li key={f.transactionId} className="flex items-center gap-3 text-sm">
                <span className="flex-1 min-w-0 text-brand-black dark:text-ink-50 truncate">
                  {f.merchant}
                  <span className="text-xs text-gray-400 dark:text-ink-50/45"> · {f.date}</span>
                </span>
                <span className="font-semibold text-brand-black dark:text-ink-50 tabular-nums">{fmtCentsRound(f.amountCents)}</span>
                <button
                  type="button"
                  onClick={() => void markReviewed(f.transactionId)}
                  disabled={reviewing === f.transactionId}
                  className="text-xs font-semibold text-brand-green dark:text-emerald-400 hover:underline disabled:opacity-50 min-h-[32px] px-1"
                >
                  {reviewing === f.transactionId ? "Saving…" : "Mark reviewed"}
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

// ── Custom-method detail + per-client template override ─────────────────────

type CustomDetail = NonNullable<ClientBudgetSetupResponse["custom"]>;

function CustomDetailSection({
  clientId,
  custom,
  onUpdated,
}: {
  clientId: string;
  custom: CustomDetail;
  onUpdated: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const visible = custom.buckets.filter((b) => !b.archived || b.actualCents > 0);
  return (
    <div className="bg-white dark:bg-ink-800 rounded-xl p-4 mb-4">
      <div className="flex items-center justify-between mb-2">
        <p className="text-xs font-semibold text-gray-500 dark:text-ink-50/65 uppercase tracking-wider">
          {custom.templateName}
          {custom.unmappedCount > 0 && (
            <span className="ml-2 normal-case tracking-normal inline-flex items-center px-2 py-0.5 rounded-full text-xs font-semibold bg-stone-100 text-gray-600 dark:bg-ink-750 dark:text-ink-50/80">
              {custom.unmappedCount} unsorted
            </span>
          )}
        </p>
        {!editing && (
          <button
            type="button"
            onClick={() => setEditing(true)}
            className="text-xs font-semibold text-brand-green dark:text-emerald-400 hover:underline min-h-[32px]"
          >
            Customize template for this client
          </button>
        )}
      </div>

      {!editing && (
        <ul className="space-y-1.5 max-h-72 overflow-y-auto pr-1">
          {visible.map((b) => (
            <li key={b.id} className="flex items-center gap-3 text-sm">
              <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${CUSTOM_RAMP_DOT[b.colorRamp]}`} aria-hidden />
              <span className="flex-1 min-w-0 text-brand-black dark:text-ink-50 truncate">
                {b.name}
                {b.archived && <span className="text-xs text-gray-400 dark:text-ink-50/45"> · Archived bucket</span>}
              </span>
              <span className={`font-semibold ${b.targetCents !== null && b.actualCents > b.targetCents ? "text-rose-600" : "text-brand-black dark:text-ink-50"}`}>
                {fmtCentsRound(b.actualCents)}
              </span>
              <span className="text-xs text-gray-500 dark:text-ink-50/65 w-24 text-right">
                {b.targetCents !== null ? `of ${fmtCentsRound(b.targetCents)}` : "no target"}
              </span>
            </li>
          ))}
        </ul>
      )}

      {editing && (
        <CustomTemplateOverrideEditor
          clientId={clientId}
          custom={custom}
          onClose={() => setEditing(false)}
          onSaved={() => { setEditing(false); onUpdated(); }}
        />
      )}
    </div>
  );
}

const CUSTOM_TARGET_TYPES: readonly CustomTargetTypeWire[] = ["fixed_amount", "percentage", "untargeted"];
const CUSTOM_TARGET_LABEL: Record<CustomTargetTypeWire, string> = {
  fixed_amount: "Fixed $",
  percentage:   "% of income",
  untargeted:   "No target",
};
const CUSTOM_RAMPS: readonly CustomColorRampWire[] = ["teal", "amber", "coral", "purple", "pink", "blue", "green", "gray"];

interface OverrideBucketDraft {
  id: string | null;
  key: string;
  name: string;
  description: string;
  targetType: CustomTargetTypeWire;
  targetStr: string;
  examples: string[];
  exampleDraft: string;
  colorRamp: CustomColorRampWire;
}

/**
 * Compact per-client snapshot editor — modifies bucket names, targets,
 * descriptions, and examples FOR THIS CLIENT ONLY (the coach's global
 * template is untouched). Saving kicks off a 30-day recategorization of the
 * client's transactions and emails them about the change.
 */
function CustomTemplateOverrideEditor({
  clientId,
  custom,
  onClose,
  onSaved,
}: {
  clientId: string;
  custom: CustomDetail;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [buckets, setBuckets] = useState<OverrideBucketDraft[]>(() =>
    custom.buckets
      .filter((b) => !b.archived)
      .map((b) => ({
        id:          b.id,
        key:         b.id,
        name:        b.name,
        description: b.description ?? "",
        targetType:  b.targetType,
        targetStr: b.targetValue === null
          ? ""
          : b.targetType === "fixed_amount"
            ? (b.targetValue / 100).toFixed(2)
            : String(b.targetValue),
        examples:     b.exampleTransactions,
        exampleDraft: "",
        colorRamp:    b.colorRamp,
      })),
  );
  const [saving, setSaving] = useState(false);

  function parsedTarget(d: OverrideBucketDraft): number | undefined {
    if (d.targetType === "untargeted") return undefined;
    const n = parseFloat(d.targetStr.replace(/[$,%]/g, ""));
    if (!Number.isFinite(n) || n < 0) return undefined;
    return d.targetType === "fixed_amount" ? Math.round(n * 100) : Math.round(n);
  }

  const valid =
    buckets.length >= 2 &&
    buckets.every((b) => b.name.trim() && (b.targetType === "untargeted" || parsedTarget(b) !== undefined)) &&
    new Set(buckets.map((b) => b.name.trim().toLowerCase())).size === buckets.length;

  function update(key: string, patch: Partial<OverrideBucketDraft>) {
    setBuckets((prev) => prev.map((b) => (b.key === key ? { ...b, ...patch } : b)));
  }

  async function save() {
    setSaving(true);
    try {
      const res = await fetch(`/api/coach/clients/${clientId}/custom-template-override`, {
        method:  "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name:        custom.templateName,
          description: custom.templateDescription ?? "",
          is_active:   true,
          buckets: buckets.map((b, i) => ({
            ...(b.id ? { id: b.id } : {}),
            name:                 b.name.trim(),
            description:          b.description.trim() || undefined,
            target_type:          b.targetType,
            ...(b.targetType !== "untargeted" ? { target_value: parsedTarget(b) } : {}),
            example_transactions: b.examples,
            color_ramp:           b.colorRamp,
            sort_order:           i,
          })),
        }),
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => null)) as { error?: string } | null;
        toast.error(data?.error ?? "Couldn't save the template changes. Please try again.");
        return;
      }
      toast.success("Template customized — recategorizing their recent transactions…");
      onSaved();
    } catch {
      toast.error("Couldn't reach the server. Please try again.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-3">
      <Alert variant="warning">
        Changes here apply to this client only — your template for everyone else stays the same.
        Their last 30 days of transactions will be re-sorted into the new buckets, and they&apos;ll be
        emailed about the update.
      </Alert>

      {buckets.map((b) => (
        <div key={b.key} className="rounded-xl border border-stone-200 dark:border-white/5 p-3 space-y-2">
          <div className="flex items-center gap-2">
            <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${CUSTOM_RAMP_DOT[b.colorRamp]}`} aria-hidden />
            <input
              aria-label="Bucket name"
              value={b.name}
              onChange={(e) => update(b.key, { name: e.target.value })}
              placeholder="Bucket name"
              className="flex-1 px-2 py-1.5 border border-stone-200 dark:border-white/5 rounded-lg text-sm font-semibold text-brand-black dark:text-ink-50 dark:bg-ink-750 focus:outline-none focus:ring-2 focus:ring-brand-green"
            />
            <button
              type="button"
              onClick={() => setBuckets((prev) => prev.filter((x) => x.key !== b.key))}
              aria-label={`Remove ${b.name || "bucket"}`}
              className="text-xs font-semibold text-gray-400 dark:text-ink-50/45 hover:text-rose-600 px-2 min-h-[32px]"
            >
              Remove
            </button>
          </div>
          <input
            aria-label="Bucket description"
            value={b.description}
            onChange={(e) => update(b.key, { description: e.target.value })}
            placeholder="Helper text (optional)"
            className="w-full px-2 py-1.5 border border-stone-200 dark:border-white/5 rounded-lg text-xs text-brand-black dark:text-ink-50 dark:bg-ink-750 focus:outline-none focus:ring-2 focus:ring-brand-green"
          />
          <div className="flex flex-wrap items-center gap-2">
            <label className="sr-only" htmlFor={`ov-tt-${b.key}`}>Target type for {b.name}</label>
            <select
              id={`ov-tt-${b.key}`}
              value={b.targetType}
              onChange={(e) => update(b.key, { targetType: e.target.value as CustomTargetTypeWire, targetStr: "" })}
              className="px-2 py-1.5 border border-stone-200 dark:border-white/5 rounded-lg text-xs text-brand-black dark:text-ink-50 dark:bg-ink-750 focus:outline-none focus:ring-2 focus:ring-brand-green min-h-[32px]"
            >
              {CUSTOM_TARGET_TYPES.map((t) => (
                <option key={t} value={t}>{CUSTOM_TARGET_LABEL[t]}</option>
              ))}
            </select>
            {b.targetType !== "untargeted" && (
              <>
                <label className="sr-only" htmlFor={`ov-tv-${b.key}`}>Target value for {b.name}</label>
                <input
                  id={`ov-tv-${b.key}`}
                  inputMode="decimal"
                  value={b.targetStr}
                  onChange={(e) => update(b.key, { targetStr: e.target.value })}
                  placeholder={b.targetType === "fixed_amount" ? "$0.00" : "0–100"}
                  className="w-28 px-2 py-1.5 border border-stone-200 dark:border-white/5 rounded-lg text-xs text-brand-black dark:text-ink-50 dark:bg-ink-750 focus:outline-none focus:ring-2 focus:ring-brand-green"
                />
              </>
            )}
            <label className="sr-only" htmlFor={`ov-ramp-${b.key}`}>Color for {b.name}</label>
            <select
              id={`ov-ramp-${b.key}`}
              value={b.colorRamp}
              onChange={(e) => update(b.key, { colorRamp: e.target.value as CustomColorRampWire })}
              className="px-2 py-1.5 border border-stone-200 dark:border-white/5 rounded-lg text-xs text-brand-black dark:text-ink-50 dark:bg-ink-750 focus:outline-none focus:ring-2 focus:ring-brand-green min-h-[32px]"
            >
              {CUSTOM_RAMPS.map((r) => (
                <option key={r} value={r}>{r}</option>
              ))}
            </select>
          </div>
          {/* Example-transaction chips */}
          <div className="flex flex-wrap items-center gap-1.5">
            {b.examples.map((ex) => (
              <span key={ex} className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold bg-stone-100 text-gray-600 dark:bg-ink-750 dark:text-ink-50/80">
                {ex}
                <button
                  type="button"
                  onClick={() => update(b.key, { examples: b.examples.filter((e2) => e2 !== ex) })}
                  aria-label={`Remove example ${ex}`}
                  className="text-gray-400 dark:text-ink-50/45 hover:text-rose-600"
                >
                  ×
                </button>
              </span>
            ))}
            <input
              aria-label={`Add example transaction for ${b.name}`}
              value={b.exampleDraft}
              onChange={(e) => update(b.key, { exampleDraft: e.target.value })}
              onKeyDown={(e) => {
                if (e.key !== "Enter" && e.key !== ",") return;
                e.preventDefault();
                const v = b.exampleDraft.trim();
                if (v && !b.examples.includes(v)) update(b.key, { examples: [...b.examples, v], exampleDraft: "" });
                else update(b.key, { exampleDraft: "" });
              }}
              placeholder="Add example…"
              className="px-2 py-0.5 border border-stone-200 dark:border-white/5 rounded-full text-[11px] dark:bg-ink-750 text-brand-black dark:text-ink-50 focus:outline-none focus:ring-2 focus:ring-brand-green min-h-[26px] w-32"
            />
          </div>
        </div>
      ))}

      <button
        type="button"
        onClick={() =>
          setBuckets((prev) => [...prev, {
            id:           null,
            key:          `new:${crypto.randomUUID()}`,
            name:         "",
            description:  "",
            targetType:   "fixed_amount",
            targetStr:    "",
            examples:     [],
            exampleDraft: "",
            colorRamp:    CUSTOM_RAMPS[prev.length % CUSTOM_RAMPS.length]!,
          }])
        }
        className="w-full px-3 py-2 rounded-xl border border-stone-200 dark:border-white/8 text-xs font-semibold text-gray-600 dark:text-ink-50/80 hover:border-brand-green min-h-[40px]"
      >
        ＋ Add bucket for this client
      </button>

      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={() => void save()}
          disabled={saving || !valid}
          className="px-4 py-2 rounded-xl bg-brand-green dark:bg-pine-deep text-white text-xs font-semibold hover:opacity-90 disabled:opacity-50 min-h-[40px]"
        >
          {saving ? "Saving…" : "Save for this client"}
        </button>
        <button
          type="button"
          onClick={onClose}
          className="px-3 py-2 rounded-xl border border-stone-200 dark:border-white/8 text-xs font-semibold text-gray-600 dark:text-ink-50/80 hover:border-brand-green min-h-[40px]"
        >
          Cancel
        </button>
      </div>
    </div>
  );
}

// ── Budget-method override editor ────────────────────────────────────────────

function BudgetMethodEditor({
  clientId,
  detail,
  setupComplete,
  onUpdated,
}: {
  clientId: string;
  detail: ClientBudgetSetupResponse;
  setupComplete: boolean;
  onUpdated: () => void;
}) {
  const router = useRouter();
  const [editing, setEditing] = useState(false);
  const [available, setAvailable] = useState<string[] | null>(null);
  const [selected, setSelected] = useState<string>(detail.methodOverride ?? detail.method);
  const [forceReset, setForceReset] = useState(false);
  const [saving, setSaving] = useState(false);

  // The flag-filtered option list comes from the coach's own settings
  // endpoint — fetched lazily the first time the editor opens.
  useEffect(() => {
    if (!editing || available !== null) return;
    fetch("/api/coach/settings/methodology")
      .then((r) => (r.ok ? (r.json() as Promise<CoachMethodologySettingsResponse>) : Promise.reject(new Error(String(r.status)))))
      .then((d) => setAvailable(d.availableMethods))
      .catch(() => setAvailable(["plan_ahead"]));
  }, [editing, available]);

  const currentMethod = detail.methodOverride ?? detail.method;
  const methodChanged = selected !== detail.method;

  async function save() {
    setSaving(true);
    try {
      const res = await fetch(`/api/coach/clients/${clientId}/budget-method`, {
        method:  "POST",
        headers: { "Content-Type": "application/json" },
        body:    JSON.stringify({ budgetMethod: selected, forceReset: methodChanged && setupComplete && forceReset }),
      });
      if (!res.ok) {
        toast.error("Couldn't update the budget method. Please try again.");
        return;
      }
      const body = (await res.json()) as ClientBudgetMethodUpdateResponse;
      toast.success(body.setupReset ? "Method updated — client will redo setup" : "Budget method updated");
      setEditing(false);
      setForceReset(false);
      onUpdated();
      router.refresh();
    } catch {
      toast.error("Couldn't reach the server. Please try again.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="bg-white dark:bg-ink-800 rounded-xl p-4 mb-4">
      <div className="flex items-center justify-between">
        <p className="text-xs font-semibold text-gray-500 dark:text-ink-50/65 uppercase tracking-wider">Budget method</p>
        {!editing && (
          <button
            type="button"
            onClick={() => setEditing(true)}
            className="text-xs font-semibold text-brand-green dark:text-emerald-400 hover:underline min-h-[32px]"
          >
            Edit
          </button>
        )}
      </div>
      {!editing && (
        <p className="text-sm text-brand-black dark:text-ink-50 mt-1">
          {METHOD_LABEL[currentMethod] ?? currentMethod}
          {detail.methodOverride && detail.methodOverride !== detail.method && (
            <span className="text-xs text-amber-700 dark:text-brand-gold-light"> · assigned, setup not redone yet</span>
          )}
        </p>
      )}
      {editing && (
        <div className="mt-2">
          {available === null ? (
            <div className="h-10 rounded-xl bg-stone-100 dark:bg-ink-700 animate-pulse" role="status" aria-label="Loading methods" />
          ) : (
            <div className="flex flex-wrap gap-2 mb-3">
              {available.map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => setSelected(m)}
                  aria-pressed={selected === m}
                  className={`px-3 py-2 rounded-full text-xs font-semibold border min-h-[36px] transition-colors ${
                    selected === m
                      ? "bg-brand-green dark:bg-pine-deep text-white border-brand-green"
                      : "bg-white dark:bg-ink-800 border-stone-200 dark:border-white/8 text-gray-600 dark:text-ink-50/80 hover:border-brand-green"
                  }`}
                >
                  {METHOD_LABEL[m] ?? m}
                </button>
              ))}
            </div>
          )}

          {methodChanged && setupComplete && (
            <Alert variant="warning" className="mb-3">
              <p className="mb-2">
                This client already completed setup under {METHOD_LABEL[detail.method] ?? detail.method}. Changing the
                method will require them to redo their setup.
              </p>
              <label className="flex items-center gap-2 font-semibold">
                <input
                  type="checkbox"
                  checked={forceReset}
                  onChange={(e) => setForceReset(e.target.checked)}
                  className="h-4 w-4 rounded accent-brand-green"
                />
                Reset their setup now and email them to redo it
              </label>
            </Alert>
          )}

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void save()}
              disabled={saving || available === null}
              className="px-4 py-2 rounded-xl bg-brand-green dark:bg-pine-deep text-white text-xs font-semibold hover:opacity-90 disabled:opacity-50 min-h-[40px]"
            >
              {saving ? "Saving…" : "Save"}
            </button>
            <button
              type="button"
              onClick={() => { setEditing(false); setSelected(detail.methodOverride ?? detail.method); setForceReset(false); }}
              className="px-3 py-2 rounded-xl border border-stone-200 dark:border-white/8 text-xs font-semibold text-gray-600 dark:text-ink-50/80 hover:border-brand-green min-h-[40px]"
            >
              Cancel
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

// ── Session-prep slide-over ──────────────────────────────────────────────────

function SessionPrepSlideOver({
  clientId,
  clientName,
  onClose,
}: {
  clientId: string;
  clientName: string | null;
  onClose: () => void;
}) {
  const [prep, setPrep] = useState<SessionPrepResponse | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "failed">("loading");
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    fetch(`/api/coach/clients/${clientId}/session-prep`, { method: "POST" })
      .then((res) => (res.ok ? (res.json() as Promise<SessionPrepResponse>) : Promise.reject(new Error(String(res.status)))))
      .then((body) => {
        if (cancelled) return;
        setPrep(body);
        setState("ready");
      })
      .catch(() => { if (!cancelled) setState("failed"); });
    return () => { cancelled = true; };
  }, [clientId, attempt]);

  function retry() {
    setPrep(null);
    setState("loading");
    setAttempt((a) => a + 1);
  }

  return (
    <div className="fixed inset-0 z-50" role="dialog" aria-modal="true" aria-label={`Session prep for ${clientName ?? "client"}`}>
      {/* Backdrop */}
      <button type="button" aria-label="Close session prep" onClick={onClose} className="absolute inset-0 bg-black/40 cursor-default" />
      {/* Panel */}
      <div className="absolute right-0 top-0 h-full w-full max-w-md bg-white dark:bg-ink-800 shadow-xl overflow-y-auto p-6">
        <div className="flex items-center justify-between mb-5">
          <h2 className="text-lg font-bold text-brand-black dark:text-ink-50">
            Session prep
            {/* Method badge (Sprint 3 contract): every AI-summary UI shows
                which budgeting framework framed the output. */}
            {prep?.method && (
              <span className="ml-2 align-middle inline-flex items-center px-2 py-0.5 rounded-full text-xs font-semibold bg-stone-100 text-gray-600 dark:bg-ink-750 dark:text-ink-50/80">
                {METHOD_LABEL[prep.method] ?? prep.method}
              </span>
            )}
          </h2>
          <button
            type="button"
            onClick={onClose}
            className="text-sm font-semibold text-gray-500 dark:text-ink-50/65 hover:text-brand-black dark:hover:text-ink-50 min-h-[36px] px-2"
          >
            Close
          </button>
        </div>
        <p className="text-xs text-gray-500 dark:text-ink-50/65 mb-4">{clientName ?? "(no name set)"}</p>

        {state === "loading" && (
          <div className="space-y-3" role="status" aria-label="Generating session prep">
            {[0, 1, 2, 3, 4].map((i) => (
              <div key={i} className="h-10 rounded-xl bg-stone-100 dark:bg-ink-700 animate-pulse" style={{ animationDelay: `${i * 80}ms` }} />
            ))}
          </div>
        )}

        {state === "failed" && <AIUnavailableCard variant="retry" onRetry={retry} />}

        {state === "ready" && prep && (
          <div className="space-y-5">
            <p className="text-sm font-semibold text-brand-black dark:text-ink-50">{prep.headline}</p>
            <PrepList title="Talking Points" items={prep.talkingPoints} />
            <PrepList title="Suggested Questions" items={prep.suggestedQuestions} />
            <PrepList title="Wins to Celebrate" items={prep.wins} />
          </div>
        )}
      </div>
    </div>
  );
}

function PrepList({ title, items }: { title: string; items: string[] }) {
  if (items.length === 0) return null;
  return (
    <div>
      <p className="text-xs font-semibold text-gray-500 dark:text-ink-50/65 uppercase tracking-wider mb-2">{title}</p>
      <ul className="space-y-1.5 list-disc pl-5">
        {items.map((item, i) => (
          <li key={i} className="text-sm text-brand-black dark:text-ink-50">{item}</li>
        ))}
      </ul>
    </div>
  );
}
