"use client";

/**
 * Coach-dashboard budget-method UI (Sprints 1–2) —
 *   • SetupStatusBadge — the 5-state setup/status chip on every client row.
 *   • ThreeBucketBar — fixed (teal) / day-to-day (amber) / sinking funds
 *     (coral) allocation bar, shown only for clients on the three-bucket
 *     method. These colors are method-specific — don't reuse them elsewhere.
 *   • ZeroBasedMiniBars — top-3 group spend-vs-budget bars for zero-based
 *     clients (semantic colors: emerald under / amber near / rose over).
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
import type {
  ClientBudgetMethodUpdateResponse,
  ClientBudgetSetupResponse,
  ClientBudgetSummaryResponse,
  CoachMethodologySettingsResponse,
  SessionPrepResponse,
  SetupNudgeResponse,
} from "@/schemas/api/responses";

const METHOD_LABEL: Record<string, string> = {
  plan_ahead:          "Three buckets",
  zero_based:          "Zero-based",
  fifty_thirty_twenty: "50/30/20",
  custom:              "Custom",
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
            <div className="rounded-xl bg-amber-50 dark:bg-ink-750 border border-amber-200 dark:border-white/8 p-3 mb-3">
              <p className="text-xs text-amber-900 dark:text-brand-gold-light mb-2">
                This client already completed setup under {METHOD_LABEL[detail.method] ?? detail.method}. Changing the
                method will require them to redo their setup.
              </p>
              <label className="flex items-center gap-2 text-xs font-semibold text-amber-900 dark:text-brand-gold-light">
                <input
                  type="checkbox"
                  checked={forceReset}
                  onChange={(e) => setForceReset(e.target.checked)}
                  className="h-4 w-4 rounded accent-brand-green"
                />
                Reset their setup now and email them to redo it
              </label>
            </div>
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
          <h2 className="text-lg font-bold text-brand-black dark:text-ink-50">Session prep</h2>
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

        {state === "failed" && (
          <div className="text-center py-10">
            <p className="text-sm text-gray-500 dark:text-ink-50/65 mb-4">Unable to generate prep.</p>
            <button
              type="button"
              onClick={retry}
              className="px-4 py-2 rounded-xl bg-brand-green dark:bg-pine-deep text-white text-sm font-semibold hover:opacity-90 min-h-[40px]"
            >
              Retry
            </button>
          </div>
        )}

        {state === "ready" && prep && (
          <div className="space-y-5">
            <p className="text-sm font-semibold text-brand-black dark:text-ink-50">{prep.headline}</p>
            <PrepList title="Talking points" items={prep.talkingPoints} />
            <PrepList title="Suggested questions" items={prep.suggestedQuestions} />
            <PrepList title="Wins to celebrate" items={prep.wins} />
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
