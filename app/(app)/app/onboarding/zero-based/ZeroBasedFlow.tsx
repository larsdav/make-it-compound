"use client";

/**
 * Guided zero-based setup flow — 4 screens with internal step state (no URL
 * params): connect accounts → income → categories → summary. Talks to the
 * /api/onboarding/zero-based/* routes (the same surface mobile will consume).
 *
 * The zero-based invariant — every dollar assigned — is enforced in the UI
 * (continue disabled until Assigned == Income, with a running "left to
 * assign" hint) AND server-side (stable error code `income_mismatch`).
 *
 * Reordering uses up/down buttons rather than drag handles — keyboard
 * accessible and 44pt-target friendly; same sort_order data model.
 */

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { PlaidLinkButton } from "@/components/plaid/PlaidLinkButton";
import { logClientError } from "@/lib/log-client";
import { GENERIC_ERRORS } from "@/lib/errors/messages";
import { fmtCentsRound } from "@/lib/format";
import { ZERO_BASED_DEFAULT_GROUPS } from "@/lib/budget-methods/defaults";
import type { ZeroBasedSetupStateResponse } from "@/schemas/api/responses";

const STEPS = ["Accounts", "Income", "Categories", "Summary"] as const;

const cardCls   = "w-full max-w-2xl bg-white dark:bg-ink-800 rounded-2xl shadow-sm border border-stone-200/70 dark:border-white/8 p-6 sm:p-8";
const inputCls  = "w-full px-3 py-2.5 border border-stone-200 dark:border-white/5 rounded-xl text-sm text-brand-black dark:text-ink-50 dark:bg-ink-750 focus:outline-none focus:ring-2 focus:ring-brand-green";
const labelCls  = "block text-xs font-semibold text-gray-500 dark:text-ink-50/65 uppercase tracking-wider mb-1.5";
const primaryBtnCls   = "px-6 py-2.5 rounded-xl bg-brand-green dark:bg-pine-deep text-white text-sm font-semibold hover:opacity-90 disabled:opacity-50 min-h-[44px]";
const secondaryBtnCls = "px-4 py-2.5 rounded-xl border border-stone-200 dark:border-white/8 text-sm font-semibold text-gray-600 dark:text-ink-50/80 hover:border-brand-green min-h-[44px]";

/** Suggested defaults, in display order. Shared with the analytics
 *  allowlist — see lib/budget-methods/defaults.ts. */
const DEFAULT_GROUPS = ZERO_BASED_DEFAULT_GROUPS;

function parseDollars(value: string): number | null {
  const n = parseFloat(value.replace(/[$,]/g, ""));
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.round(n * 100);
}

async function postJson(url: string, body: unknown): Promise<{ ok: boolean; code?: string }> {
  try {
    const res = await fetch(url, {
      method:  "POST",
      headers: { "Content-Type": "application/json" },
      body:    JSON.stringify(body),
    });
    if (res.ok) return { ok: true };
    const data = (await res.json().catch(() => null)) as { code?: string } | null;
    return { ok: false, code: data?.code };
  } catch {
    return { ok: false };
  }
}

interface CategoryDraft {
  key:       string;
  name:      string;
  group:     string;
  amountStr: string;
  enabled:   boolean;
}

function defaultDrafts(): CategoryDraft[] {
  return DEFAULT_GROUPS.flatMap(({ group, categories }) =>
    categories.map((name) => ({
      key:       `${group}:${name}`,
      name,
      group,
      amountStr: "",
      enabled:   true,
    })),
  );
}

export default function ZeroBasedFlow({
  hasPlaid,
  coachConnected,
  initialIncomeCents,
  incomeSyncedFromProfile = false,
  firstSetup = false,
}: {
  hasPlaid: boolean;
  coachConnected: boolean;
  initialIncomeCents: number | null;
  /** Income comes from the (household-summed) profile take-home — the income
   *  input renders read-only with a "change it in Settings" note. */
  incomeSyncedFromProfile?: boolean;
  /** First-ever budget setup (new-user onboarding) — the summary screen is
   *  the whole flow's completion moment and gets the celebration framing. */
  firstSetup?: boolean;
}) {
  const router = useRouter();
  const [step, setStep] = useState(hasPlaid ? 1 : 0);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  // ── Screen 2 state ──
  const [incomeStr, setIncomeStr] = useState(
    initialIncomeCents !== null ? (initialIncomeCents / 100).toFixed(2) : "",
  );
  const [incomeCents, setIncomeCents] = useState<number | null>(initialIncomeCents);

  // ── Screen 3 state ──
  const [drafts, setDrafts] = useState<CategoryDraft[]>(defaultDrafts);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [newCat, setNewCat] = useState({ name: "", group: DEFAULT_GROUPS[0]!.group });
  const resumeRequested = useRef(false);

  // Resume: merge any previously-saved categories over the defaults.
  useEffect(() => {
    if (resumeRequested.current) return;
    resumeRequested.current = true;
    fetch("/api/onboarding/zero-based/categories")
      .then((r) => (r.ok ? (r.json() as Promise<ZeroBasedSetupStateResponse>) : Promise.reject(new Error(String(r.status)))))
      .then((data) => {
        if (data.categories.length === 0) return;
        setDrafts(() => {
          const saved = [...data.categories].sort((a, b) => a.sortOrder - b.sortOrder);
          const savedKeys = new Set(saved.map((c) => `${c.group}:${c.name}`));
          const savedDrafts: CategoryDraft[] = saved.map((c) => ({
            key:       `${c.group}:${c.name}`,
            name:      c.name,
            group:     c.group,
            amountStr: (c.monthlyBudgetCents / 100).toFixed(2),
            enabled:   true,
          }));
          const untouchedDefaults = defaultDrafts()
            .filter((d) => !savedKeys.has(d.key))
            .map((d) => ({ ...d, enabled: false }));
          return [...savedDrafts, ...untouchedDefaults];
        });
      })
      .catch((e: unknown) => {
        logClientError("zero_based.resume_failed", e, { module: "onboarding.zero-based" });
      });
  }, []);

  const assignedCents = useMemo(
    () => drafts.filter((d) => d.enabled).reduce((sum, d) => sum + (parseDollars(d.amountStr) ?? 0), 0),
    [drafts],
  );
  const remainingCents = (incomeCents ?? 0) - assignedCents;
  const balanced = incomeCents !== null && incomeCents > 0 && remainingCents === 0;

  /** Drafts grouped in DEFAULT_GROUPS order, custom groups appended. */
  const grouped = useMemo(() => {
    const order = new Map<string, number>(DEFAULT_GROUPS.map((g, i) => [g.group, i]));
    const byGroup = new Map<string, CategoryDraft[]>();
    for (const d of drafts) {
      const list = byGroup.get(d.group) ?? [];
      list.push(d);
      byGroup.set(d.group, list);
    }
    return [...byGroup.entries()].sort(
      (a, b) => (order.get(a[0]) ?? 99) - (order.get(b[0]) ?? 99),
    );
  }, [drafts]);

  // ── Screen 2 actions ──
  async function saveIncome() {
    const cents = parseDollars(incomeStr);
    if (cents === null || cents <= 0) {
      setError("Enter your monthly take-home pay to continue.");
      return;
    }
    setSaving(true);
    setError(null);
    const res = await postJson("/api/onboarding/zero-based/income", { monthlyIncomeCents: cents });
    setSaving(false);
    if (!res.ok) { setError(GENERIC_ERRORS.unreachable); return; }
    setIncomeCents(cents);
    setStep(2);
  }

  // ── Screen 3 actions ──
  function toggle(key: string) {
    setDrafts((prev) => prev.map((d) => (d.key === key ? { ...d, enabled: !d.enabled } : d)));
  }

  function setAmount(key: string, amountStr: string) {
    setDrafts((prev) => prev.map((d) => (d.key === key ? { ...d, amountStr } : d)));
  }

  function addCustom() {
    const name = newCat.name.trim();
    if (!name) return;
    const key = `${newCat.group}:${name}`;
    if (drafts.some((d) => d.key === key)) return;
    setDrafts((prev) => [...prev, { key, name, group: newCat.group, amountStr: "", enabled: true }]);
    setNewCat((p) => ({ ...p, name: "" }));
  }

  /** Move a category up/down WITHIN its group (sort_order is per the full
   *  list, groups stay contiguous in render order). */
  function move(key: string, dir: -1 | 1) {
    setDrafts((prev) => {
      const idx = prev.findIndex((d) => d.key === key);
      if (idx < 0) return prev;
      const group = prev[idx]!.group;
      const siblings = prev.map((d, i) => ({ d, i })).filter((x) => x.d.group === group);
      const pos = siblings.findIndex((x) => x.i === idx);
      const swapWith = siblings[pos + dir];
      if (!swapWith) return prev;
      const next = [...prev];
      [next[idx], next[swapWith.i]] = [next[swapWith.i]!, next[idx]!];
      return next;
    });
  }

  async function saveCategories() {
    if (!balanced) return;
    const payload = drafts
      .filter((d) => d.enabled)
      .map((d, i) => ({
        name:               d.name,
        group:              d.group,
        monthlyBudgetCents: parseDollars(d.amountStr) ?? 0,
        sortOrder:          i,
      }));
    setSaving(true);
    setError(null);
    const res = await postJson("/api/onboarding/zero-based/categories", { categories: payload });
    setSaving(false);
    if (!res.ok) {
      setError(res.code === "income_mismatch"
        ? "Your assigned total no longer matches your income — adjust the amounts and try again."
        : GENERIC_ERRORS.unreachable);
      return;
    }
    setStep(3);
  }

  // ── Screen 4 actions ──
  async function finish() {
    setSaving(true);
    setError(null);
    const res = await postJson("/api/onboarding/zero-based/complete", {});
    setSaving(false);
    if (!res.ok) { setError(GENERIC_ERRORS.unreachable); return; }
    router.push("/app");
  }

  const enabledByGroup = grouped
    .map(([group, items]) => ({ group, items: items.filter((d) => d.enabled) }))
    .filter((g) => g.items.length > 0);

  return (
    <div className={cardCls}>
      {/* Step indicator */}
      <ol className="flex items-center gap-1.5 mb-8" aria-label="Setup progress">
        {STEPS.map((label, i) => (
          <li key={label} className="flex-1">
            <div
              className={`h-1.5 rounded-full ${i <= step ? "bg-brand-green dark:bg-emerald-400" : "bg-stone-200 dark:bg-ink-700"}`}
              aria-hidden
            />
            <span className={`mt-1.5 hidden sm:block text-[11px] font-semibold ${i === step ? "text-brand-green dark:text-emerald-400" : "text-gray-400 dark:text-ink-50/45"}`}>
              {label}
            </span>
          </li>
        ))}
      </ol>

      {error && (
        <p className="mb-4 text-sm text-rose-600 dark:text-rose-400" role="alert">{error}</p>
      )}

      {/* ── Screen 1: connect accounts ── */}
      {step === 0 && (
        <div>
          <h1 className="text-2xl font-bold text-brand-black dark:text-ink-50 mb-2">Connect your accounts</h1>
          <p className="text-sm text-gray-500 dark:text-ink-50/65 mb-6">
            Link your bank so we can match your spending to your categories automatically.
            Your credentials never touch our servers.
          </p>
          <div className="flex items-center gap-3">
            <PlaidLinkButton
              mode="create"
              label="Connect with Plaid"
              className={primaryBtnCls}
              onLinked={() => setStep(1)}
            />
            <button type="button" className={secondaryBtnCls} onClick={() => setStep(1)}>
              Skip for now
            </button>
          </div>
        </div>
      )}

      {/* ── Screen 2: income ── */}
      {step === 1 && (
        <div>
          <h1 className="text-2xl font-bold text-brand-black dark:text-ink-50 mb-2">What do you take home each month?</h1>
          <p className="text-sm text-gray-500 dark:text-ink-50/65 mb-6">
            We&apos;ll use this to make sure every dollar has a job.
          </p>
          <label htmlFor="zb-income" className={labelCls}>Monthly take-home (after taxes)</label>
          <input
            id="zb-income"
            inputMode="decimal"
            placeholder="$0.00"
            value={incomeStr}
            onChange={(e) => setIncomeStr(e.target.value)}
            readOnly={incomeSyncedFromProfile}
            className={`${inputCls} text-lg font-semibold ${incomeSyncedFromProfile ? "mb-3 opacity-80" : "mb-8"}`}
          />
          {incomeSyncedFromProfile && (
            <p className="text-sm text-gray-500 dark:text-ink-50/65 mb-8">
              Synced from the take-home income on your profile — for households, everyone&apos;s
              combined. To change it, update your profile in Settings.
            </p>
          )}
          <div className="flex justify-end">
            <button type="button" onClick={() => void saveIncome()} disabled={saving} className={primaryBtnCls}>
              {saving ? "Saving…" : "Save & continue"}
            </button>
          </div>
        </div>
      )}

      {/* ── Screen 3: categories ── */}
      {step === 2 && (
        <div>
          <h1 className="text-2xl font-bold text-brand-black dark:text-ink-50 mb-2">Give every dollar a job</h1>
          <p className="text-sm text-gray-500 dark:text-ink-50/65 mb-6">
            Assign a monthly amount to each category until nothing is left over. Uncheck what you don&apos;t need, add what&apos;s missing.
          </p>

          <div className="space-y-3 mb-6">
            {grouped.map(([group, items]) => {
              const isCollapsed = collapsed.has(group);
              const groupTotal = items.filter((d) => d.enabled).reduce((s, d) => s + (parseDollars(d.amountStr) ?? 0), 0);
              return (
                <section key={group} className="rounded-xl border border-stone-200 dark:border-white/5">
                  <button
                    type="button"
                    onClick={() =>
                      setCollapsed((prev) => {
                        const next = new Set(prev);
                        if (next.has(group)) next.delete(group); else next.add(group);
                        return next;
                      })
                    }
                    aria-expanded={!isCollapsed}
                    className="w-full flex items-center justify-between px-4 py-3 min-h-[44px]"
                  >
                    <span className="text-sm font-bold text-brand-black dark:text-ink-50">{group}</span>
                    <span className="text-xs text-gray-500 dark:text-ink-50/65">
                      {fmtCentsRound(groupTotal)}/mo {isCollapsed ? "▸" : "▾"}
                    </span>
                  </button>
                  {!isCollapsed && (
                    <ul className="px-4 pb-3 space-y-2">
                      {items.map((d, idx) => (
                        <li key={d.key} className="flex items-center gap-2">
                          <input
                            id={`zb-cat-${d.key}`}
                            type="checkbox"
                            checked={d.enabled}
                            onChange={() => toggle(d.key)}
                            className="h-5 w-5 rounded accent-brand-green"
                          />
                          <label
                            htmlFor={`zb-cat-${d.key}`}
                            className={`flex-1 min-w-0 text-sm truncate ${d.enabled ? "text-brand-black dark:text-ink-50" : "text-gray-400 dark:text-ink-50/45 line-through"}`}
                          >
                            {d.name}
                          </label>
                          <div className="flex flex-col">
                            <button
                              type="button"
                              onClick={() => move(d.key, -1)}
                              disabled={idx === 0}
                              aria-label={`Move ${d.name} up`}
                              className="text-xs text-gray-400 hover:text-brand-green disabled:opacity-30 px-1.5 leading-4"
                            >
                              ▲
                            </button>
                            <button
                              type="button"
                              onClick={() => move(d.key, 1)}
                              disabled={idx === items.length - 1}
                              aria-label={`Move ${d.name} down`}
                              className="text-xs text-gray-400 hover:text-brand-green disabled:opacity-30 px-1.5 leading-4"
                            >
                              ▼
                            </button>
                          </div>
                          <div className="w-28">
                            <label className="sr-only" htmlFor={`zb-amt-${d.key}`}>Monthly budget for {d.name}</label>
                            <input
                              id={`zb-amt-${d.key}`}
                              inputMode="decimal"
                              placeholder="$0"
                              value={d.amountStr}
                              disabled={!d.enabled}
                              onChange={(e) => setAmount(d.key, e.target.value)}
                              className={`${inputCls} text-right disabled:opacity-40`}
                            />
                          </div>
                        </li>
                      ))}
                    </ul>
                  )}
                </section>
              );
            })}
          </div>

          {/* Add custom category */}
          <div className="rounded-xl bg-stone-50 dark:bg-ink-750 p-4 mb-6">
            <p className={labelCls}>Add category</p>
            <div className="flex flex-col sm:flex-row gap-2">
              <input
                aria-label="Category name"
                placeholder="Name (e.g. Daycare)"
                value={newCat.name}
                onChange={(e) => setNewCat((p) => ({ ...p, name: e.target.value }))}
                onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); addCustom(); } }}
                className={inputCls}
              />
              <select
                aria-label="Category group"
                value={newCat.group}
                onChange={(e) => setNewCat((p) => ({ ...p, group: e.target.value }))}
                className={`${inputCls} sm:w-44`}
              >
                {DEFAULT_GROUPS.map((g) => (
                  <option key={g.group} value={g.group}>{g.group}</option>
                ))}
              </select>
              <button type="button" onClick={addCustom} className={secondaryBtnCls}>＋ Add</button>
            </div>
          </div>

          {/* Running totals */}
          <div className="rounded-xl bg-stone-50 dark:bg-ink-750 p-4 mb-6 space-y-1 text-sm">
            <p className="flex justify-between text-gray-500 dark:text-ink-50/65">
              <span>Income</span><strong className="text-brand-black dark:text-ink-50">{fmtCentsRound(incomeCents ?? 0)}</strong>
            </p>
            <p className="flex justify-between text-gray-500 dark:text-ink-50/65">
              <span>Assigned</span><strong className="text-brand-black dark:text-ink-50">{fmtCentsRound(assignedCents)}</strong>
            </p>
            <p className={`flex justify-between font-semibold ${remainingCents === 0 ? "text-emerald-600 dark:text-emerald-400" : "text-rose-600 dark:text-rose-400"}`}>
              <span>Remaining</span><span>{fmtCentsRound(remainingCents)}</span>
            </p>
            {!balanced && (
              <p className="text-xs text-gray-500 dark:text-ink-50/65 pt-1">
                {remainingCents > 0
                  ? `You have ${fmtCentsRound(remainingCents)} left to assign.`
                  : `You've over-assigned by ${fmtCentsRound(Math.abs(remainingCents))}.`}
              </p>
            )}
          </div>

          <div className="flex justify-end">
            <button
              type="button"
              onClick={() => void saveCategories()}
              disabled={saving || !balanced}
              className={primaryBtnCls}
              title={balanced ? undefined : "Assign every dollar of income to continue"}
            >
              {saving ? "Saving…" : "Save & continue"}
            </button>
          </div>
        </div>
      )}

      {/* ── Screen 4: summary ── */}
      {step === 3 && (
        <div>
          {firstSetup && <div className="text-4xl mb-2" aria-hidden="true">🎉</div>}
          <h1 className="text-2xl font-bold text-brand-black dark:text-ink-50 mb-2">
            {firstSetup ? "You're all set — every dollar has a job" : "Every dollar has a job"}
          </h1>
          <p className="text-sm text-gray-500 dark:text-ink-50/65 mb-6">
            {fmtCentsRound(assignedCents)} assigned across {drafts.filter((d) => d.enabled).length} categories — exactly your monthly income.
            {firstSetup && " Your dashboard is ready, and a quick checklist there will help you finish up."}
          </p>

          <div className="space-y-4 mb-6">
            {enabledByGroup.map(({ group, items }) => (
              <div key={group}>
                <p className={labelCls}>{group}</p>
                <ul className="space-y-1.5">
                  {items.map((d) => (
                    <li key={d.key} className="flex items-center justify-between rounded-xl border border-stone-200 dark:border-white/5 px-4 py-2.5 text-sm">
                      <span className="text-brand-black dark:text-ink-50 truncate">{d.name}</span>
                      <span className="font-bold text-brand-black dark:text-ink-50">{fmtCentsRound(parseDollars(d.amountStr) ?? 0)}</span>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>

          {coachConnected && (
            <p className="text-sm text-gray-500 dark:text-ink-50/65 mb-6">
              Your coach will be notified that your plan is ready to review.
            </p>
          )}

          <div className="flex items-center justify-between">
            <button type="button" onClick={() => setStep(2)} className={secondaryBtnCls}>
              ← Adjust categories
            </button>
            <button type="button" onClick={() => void finish()} disabled={saving} className={primaryBtnCls}>
              {saving ? "Finishing…" : "Go to my dashboard"}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
