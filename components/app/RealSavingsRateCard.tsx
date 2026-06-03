"use client";

/**
 * "Your real savings rate" — the reveal.
 *
 * Most people think their savings rate is the few percent of surplus they see
 * left in checking. It isn't: the 401(k), employer match, and HSA they save
 * BEFORE the paycheck lands are invisible to a cash-flow-only app. This card
 * animates from that naive net number UP to the true gross rate and breaks it
 * into a stacked bar — including the employer match framed as free money.
 *
 * Clicking "How is this calculated?" expands a step-by-step breakdown showing
 * the income basis and savings components that produce the displayed rate.
 *
 * Data comes from [[lib/savings-rate]].grossSavingsBreakdown (server-computed,
 * household-aware via [[lib/savings/pretax]]). When no pre-tax buckets are set,
 * the card flips to a one-tap "complete your paycheck" prompt.
 */

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import type { GrossSavingsBreakdown } from "@/lib/savings-rate";

function fmtMoney(cents: number): string {
  return new Intl.NumberFormat("en-US", {
    style: "currency", currency: "USD", maximumFractionDigits: 0,
  }).format(Math.round(cents / 100));
}

function prefersReducedMotion(): boolean {
  return typeof window !== "undefined"
    && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;
}

/** Count up to `target` over ~900ms, easing out. Respects reduced-motion.
 *  Stays at 0 until `run` flips true (card scrolled into view). All state
 *  updates happen inside RAF callbacks — never synchronously in the effect. */
function useCountUp(target: number | null, run: boolean): number {
  const [val, setVal] = useState(0);
  const raf = useRef<number | null>(null);

  useEffect(() => {
    if (target === null || !run) return;

    if (prefersReducedMotion()) {
      raf.current = requestAnimationFrame(() => setVal(target));
      return () => { if (raf.current) cancelAnimationFrame(raf.current); };
    }

    const start = performance.now();
    const duration = 900;
    const tick = (now: number) => {
      const t = Math.min(1, (now - start) / duration);
      const eased = 1 - Math.pow(1 - t, 3);
      setVal(Math.round(target * eased));
      if (t < 1) raf.current = requestAnimationFrame(tick);
    };
    raf.current = requestAnimationFrame(tick);
    return () => { if (raf.current) cancelAnimationFrame(raf.current); };
  }, [target, run]);

  return target === null ? 0 : val;
}

const SEGMENTS = [
  { key: "cashSavedCents",       label: "Cash saved", cls: "bg-emerald-400",  dot: "bg-emerald-400" },
  { key: "savingsTransferCents", label: "Savings",    cls: "bg-teal-300",     dot: "bg-teal-300" },
  { key: "investTransferCents",  label: "Investing",  cls: "bg-violet-400",   dot: "bg-violet-400" },
  { key: "four01kCents",         label: "401(k)",     cls: "bg-brand-green",  dot: "bg-brand-green" }, // gitleaks:allow
  { key: "matchCents",           label: "Employer match", cls: "bg-brand-gold", dot: "bg-brand-gold" },
  { key: "hsaCents",             label: "HSA",        cls: "bg-sky-400",      dot: "bg-sky-400" },
] as const;

function CalcRow({
  label, cents, prefix, bold, badge,
}: {
  label: string;
  cents: number;
  prefix?: "+" | "=";
  bold?: boolean;
  badge?: string;
}) {
  return (
    <div className={`flex items-center justify-between gap-2 ${bold ? "font-semibold text-white" : "text-emerald-100/80"}`}>
      <span className="flex items-center gap-1.5 min-w-0">
        <span className={`w-3 shrink-0 text-right text-emerald-400/70 ${prefix ? "" : "opacity-0"}`}>{prefix}</span>
        <span className="truncate">{label}</span>
        {badge && (
          <span className="shrink-0 text-[9px] font-bold bg-brand-gold/30 text-brand-gold px-1.5 py-0.5 rounded-full uppercase tracking-wide">
            {badge}
          </span>
        )}
      </span>
      <span className="tabular-nums shrink-0">{fmtMoney(cents)}</span>
    </div>
  );
}

export default function RealSavingsRateCard({
  breakdown,
  monthsLabel,
  detectedAccountLabels,
  settingsHref = "/app/settings/account",
}: {
  breakdown: GrossSavingsBreakdown;
  /** e.g. "6-mo avg" — small caption under the headline. */
  monthsLabel?: string;
  /** Linked retirement/HSA accounts detected for the household — strengthens
   *  the empty-state nudge ("you've linked a 401(k)…"). See lib/savings/detect-pretax. */
  detectedAccountLabels?: string[];
  settingsHref?: string;
}) {
  const {
    grossRatePct, netRatePct, components, takeHomeCents, taxesCents,
    totalSavedCents, totalIncomeCents, hasPretax, usingDeclaredGross,
  } = breakdown;

  // Trigger the count-up once the card scrolls into view.
  const cardRef = useRef<HTMLDivElement | null>(null);
  const [visible, setVisible] = useState(false);
  const [showBreakdown, setShowBreakdown] = useState(false);

  useEffect(() => {
    const el = cardRef.current;
    if (!el) return;
    const io = new IntersectionObserver(([e]) => {
      if (e?.isIntersecting) { setVisible(true); io.disconnect(); }
    }, { threshold: 0.4 });
    io.observe(el);
    return () => io.disconnect();
  }, []);

  const shownRate = useCountUp(grossRatePct, visible);

  // ── Empty state: nothing to reveal (no pre-tax AND no usable gross) →
  //    prompt to complete the paycheck. ──
  if (!hasPretax && !usingDeclaredGross) {
    return (
      <div
        ref={cardRef}
        className="rounded-2xl border border-stone-200/70 dark:border-gray-800 bg-white dark:bg-gray-900 p-6 shadow-sm dark:shadow-none"
      >
        <p className="text-xs font-bold uppercase tracking-widest text-brand-gold mb-1">Your real savings rate</p>
        <p className="text-sm text-slate-600 dark:text-slate-300">
          You&apos;re saving{" "}
          <span className="font-bold text-brand-black dark:text-white">{netRatePct ?? "—"}%</span>{" "}
          of your take-home — but that misses the money you save{" "}
          <em>before</em> your paycheck lands. Add your 401(k), employer match, and HSA to
          see your true number.
        </p>
        {detectedAccountLabels && detectedAccountLabels.length > 0 && (
          <p className="mt-2 rounded-lg bg-brand-green/10 px-3 py-2 text-xs text-brand-green dark:text-emerald-300">
            We noticed your linked {detectedAccountLabels.slice(0, 2).join(" & ")} — add your monthly
            contribution to fold it into your rate.
          </p>
        )}
        <Link
          href={settingsHref}
          className="mt-4 inline-flex items-center gap-1.5 rounded-xl bg-brand-green px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-800 transition-colors"
        >
          Complete your paycheck →
        </Link>
      </div>
    );
  }

  const segs = SEGMENTS.map((s) => ({ ...s, cents: components[s.key] })).filter((s) => s.cents > 0);
  const totalForBar = segs.reduce((sum, s) => sum + s.cents, 0) || 1;
  const reveal = netRatePct !== null && grossRatePct !== null ? grossRatePct - netRatePct : null;
  const matchAnnual = components.matchCents * 12;

  // Label for the income-basis total. On the true-gross basis the denominator is
  // the user's declared gross plus employer match (total compensation); on the
  // FIRE basis it's take-home + pre-tax with taxes deliberately excluded.
  const basisLabel = usingDeclaredGross
    ? (components.matchCents > 0 ? "Gross pay + match" : "Gross income")
    : "Income basis (taxes excluded)";

  return (
    <div
      ref={cardRef}
      className="relative overflow-hidden rounded-2xl bg-gradient-to-br from-brand-green via-emerald-800 to-emerald-950 p-6 sm:p-8 text-white shadow-lg shadow-emerald-950/20"
    >
      <div aria-hidden className="pointer-events-none absolute -right-16 -top-16 h-48 w-48 rounded-full bg-brand-gold/20 blur-3xl" />

      <div className="relative">
        <p className="text-xs font-semibold uppercase tracking-wider text-emerald-200/80">Your real savings rate</p>

        <div className="mt-2 flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <span className="text-5xl font-bold tracking-tight sm:text-6xl tabular-nums">{shownRate}%</span>
          {reveal !== null && reveal > 0 && (
            <span className="text-sm font-medium text-brand-gold">
              up from {netRatePct}% in cash flow alone
            </span>
          )}
          {reveal !== null && reveal < 0 && usingDeclaredGross && (
            <span className="text-sm font-medium text-emerald-200/70">
              of your gross pay · {netRatePct}% of take-home
            </span>
          )}
        </div>
        <p className="mt-1 text-xs text-emerald-200/70">
          {fmtMoney(totalSavedCents)}/mo of every paycheck goes to your future
          {monthsLabel ? ` · ${monthsLabel}` : ""}
        </p>

        {/* Stacked bar */}
        <div className="mt-5 flex h-3 w-full overflow-hidden rounded-full bg-white/10">
          {segs.map((s) => (
            <div
              key={s.key}
              className={`${s.cls} h-full transition-[width] duration-700 ease-out`}
              style={{ width: visible ? `${(s.cents / totalForBar) * 100}%` : "0%" }}
              title={`${s.label}: ${fmtMoney(s.cents)}/mo`}
            />
          ))}
        </div>

        {/* Legend */}
        <ul className="mt-4 grid grid-cols-2 gap-x-4 gap-y-2 sm:grid-cols-4">
          {segs.map((s) => (
            <li key={s.key} className="flex items-center gap-2">
              <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${s.dot}`} aria-hidden />
              <span className="min-w-0">
                <span className="block text-[11px] leading-tight text-emerald-200/70">{s.label}</span>
                <span className="block text-sm font-semibold tabular-nums">{fmtMoney(s.cents)}/mo</span>
              </span>
            </li>
          ))}
        </ul>

        {/* Employer match callout */}
        {components.matchCents > 0 && (
          <div className="mt-5 rounded-xl bg-brand-gold/15 px-4 py-3 ring-1 ring-brand-gold/30">
            <p className="text-sm font-semibold text-brand-gold">
              💰 Free money: {fmtMoney(matchAnnual)}/yr from your employer
            </p>
            <p className="mt-0.5 text-xs text-emerald-100/80">
              That&apos;s an instant 100% return on the {fmtMoney(components.matchCents)}/mo you contribute to earn it — counted in your rate above.
            </p>
          </div>
        )}

        {/* How is this calculated? */}
        <div className="mt-4">
          <button
            type="button"
            onClick={() => setShowBreakdown((p) => !p)}
            className="flex items-center gap-1.5 text-xs text-emerald-200/70 hover:text-white transition-colors"
          >
            How is this calculated?
            <svg
              className={`w-3 h-3 transition-transform duration-200 ${showBreakdown ? "rotate-180" : ""}`}
              fill="none"
              stroke="currentColor"
              viewBox="0 0 24 24"
              aria-hidden
            >
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
            </svg>
          </button>

          {showBreakdown && (
            <div className="mt-3 rounded-xl bg-black/20 px-4 py-4 text-xs space-y-4">
              {/* Income basis */}
              <div className="space-y-1.5">
                <p className="text-[10px] font-semibold uppercase tracking-wider text-emerald-300/70 mb-2">
                  Income basis (monthly avg)
                </p>
                <CalcRow label="Take-home pay" cents={takeHomeCents} />
                {taxesCents > 0 && (
                  <CalcRow label="Income tax withheld" cents={taxesCents} prefix="+" />
                )}
                {components.four01kCents > 0 && (
                  <CalcRow label="401(k) deferral" cents={components.four01kCents} prefix="+" />
                )}
                {components.matchCents > 0 && (
                  <CalcRow label="Employer match" cents={components.matchCents} prefix="+" badge="free" />
                )}
                {components.hsaCents > 0 && (
                  <CalcRow label="HSA (payroll)" cents={components.hsaCents} prefix="+" />
                )}
                <div className="border-t border-white/15 pt-1.5">
                  <CalcRow label={basisLabel} cents={totalIncomeCents} prefix="=" bold />
                </div>
                {!usingDeclaredGross && (
                  <p className="text-[10px] text-emerald-200/50 pt-1">
                    Taxes are excluded from both sides (FIRE convention). Add your gross
                    pay in settings to measure savings as a true % of gross.
                  </p>
                )}
              </div>

              {/* Savings */}
              <div className="space-y-1.5 border-t border-white/15 pt-3">
                <p className="text-[10px] font-semibold uppercase tracking-wider text-emerald-300/70 mb-2">
                  Savings (monthly avg)
                </p>
                <CalcRow label="Cash surplus" cents={components.cashSavedCents} />
                {components.savingsTransferCents > 0 && (
                  <CalcRow label="Savings transfers" cents={components.savingsTransferCents} prefix="+" />
                )}
                {components.investTransferCents > 0 && (
                  <CalcRow label="Investing transfers" cents={components.investTransferCents} prefix="+" />
                )}
                {components.four01kCents > 0 && (
                  <CalcRow label="401(k)" cents={components.four01kCents} prefix="+" />
                )}
                {components.matchCents > 0 && (
                  <CalcRow label="Employer match" cents={components.matchCents} prefix="+" badge="free" />
                )}
                {components.hsaCents > 0 && (
                  <CalcRow label="HSA" cents={components.hsaCents} prefix="+" />
                )}
                <div className="border-t border-white/15 pt-1.5">
                  <CalcRow label="Total saving" cents={totalSavedCents} prefix="=" bold />
                </div>
              </div>

              {/* Formula */}
              <div className="border-t border-white/15 pt-3 text-emerald-100/70">
                <span className="font-mono">{fmtMoney(totalSavedCents)} ÷ {fmtMoney(totalIncomeCents)}</span>
                {" = "}
                <span className="font-bold text-white text-sm">{grossRatePct}%</span>
                {monthsLabel && (
                  <span className="text-emerald-200/50 ml-2">· {monthsLabel}</span>
                )}
              </div>
            </div>
          )}
        </div>

        <Link
          href={settingsHref}
          className="mt-4 inline-block text-xs text-emerald-200/70 underline-offset-2 hover:text-white hover:underline transition-colors"
        >
          Update your paycheck details
        </Link>
      </div>
    </div>
  );
}
