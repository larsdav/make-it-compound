"use client";

/**
 * Contribution-waterfall card — the user's saved priority order for where
 * savings go first (employer match → HSA → Roth → 401(k) → taxable, or
 * however they've arranged/relabeled it). `computeWaterfallProgress`
 * (lib/planning/waterfall) is pure, so every local edit (reorder,
 * enable/disable, manual YTD, custom target, HSA coverage, target mode)
 * recomputes progress bars instantly; "Save order" PUTs the whole config to
 * /api/planning/settings, then `router.refresh()` reconciles with the
 * server (the HSA-vault mutation pattern).
 */

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import Card from "@/components/ui/Card";
import Badge from "@/components/ui/Badge";
import Button from "@/components/ui/Button";
import ProgressBar from "@/components/ui/ProgressBar";
import MoneyInput from "@/components/ui/MoneyInput";
import Select from "@/components/ui/Select";
import Switch from "@/components/ui/Switch";
import { fmtCents } from "@/lib/format";
import { computeWaterfallProgress } from "@/lib/planning/waterfall";
import type { WaterfallContext, WaterfallStepProgress } from "@/lib/planning/waterfall";
import type { WaterfallConfig, WaterfallStep } from "@/lib/planning/settings";

/** Step keys the IRS actually caps — only these offer a "Max" target mode.
 *  (employer_match/taxable have no IRS ceiling; mirrors stepTarget()'s own
 *  switch in lib/planning/waterfall.ts.) */
const MAX_ELIGIBLE = new Set(["hsa", "roth_ira", "traditional_401k"]);

async function readError(res: Response): Promise<string> {
  const json = (await res.json().catch(() => ({}))) as { error?: string };
  return json.error ?? "Something went wrong. Please try again.";
}

export default function WaterfallCard({
  initialWaterfall,
  ctx,
}: {
  initialWaterfall: WaterfallConfig;
  ctx:              WaterfallContext;
}) {
  const router = useRouter();
  const [config, setConfig] = useState<WaterfallConfig>(initialWaterfall);
  const [dirty, setDirty] = useState(false);
  const [pending, setPending] = useState(false);

  // Pure recompute — instant local feedback on every edit.
  const progress = useMemo(() => computeWaterfallProgress(config, ctx), [config, ctx]);

  function updateStep(idx: number, patch: Partial<WaterfallStep>) {
    setConfig((prev) => ({
      ...prev,
      steps: prev.steps.map((s, i) => (i === idx ? { ...s, ...patch } : s)),
    }));
    setDirty(true);
  }

  function moveStep(idx: number, direction: -1 | 1) {
    setConfig((prev) => {
      const j = idx + direction;
      if (j < 0 || j >= prev.steps.length) return prev;
      const stepAtIdx = prev.steps[idx];
      const stepAtJ = prev.steps[j];
      if (!stepAtIdx || !stepAtJ) return prev;
      const steps = [...prev.steps];
      steps[idx] = stepAtJ;
      steps[j] = stepAtIdx;
      return { ...prev, steps };
    });
    setDirty(true);
  }

  async function save() {
    setPending(true);
    try {
      const res = await fetch("/api/planning/settings", {
        method:  "PUT",
        headers: { "Content-Type": "application/json" },
        body:    JSON.stringify({ waterfall: config }),
      });
      if (!res.ok) { toast.error(await readError(res)); return; }
      toast.success("Contribution order saved");
      setDirty(false);
      router.refresh();
    } catch {
      toast.error("Couldn't reach the server. Check your connection and try again.");
    } finally {
      setPending(false);
    }
  }

  return (
    <Card bordered className="p-5 space-y-4">
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="font-semibold text-brand-black dark:text-ink-50">Contribution waterfall</p>
          <p className="text-xs text-gray-500 dark:text-ink-50/65 mt-0.5">Your priority order for where savings go first.</p>
        </div>
        {dirty && (
          <Button type="button" variant="primary" size="sm" onClick={() => void save()} loading={pending}>
            {pending ? "Saving…" : "Save order"}
          </Button>
        )}
      </div>

      {progress.limitsUnavailable && (
        <p className="text-xs text-amber-700 dark:text-brand-gold-light bg-amber-50 dark:bg-amber-950/30 rounded-lg px-3 py-2">
          {ctx.currentYear} contribution limits aren&apos;t loaded yet — targets will show once they are.
        </p>
      )}

      <div className="space-y-3">
        {config.steps.map((step, idx) => {
          const stepProgress = progress.steps[idx];
          if (!stepProgress) return null;
          return (
            <WaterfallStepRow
              key={step.key}
              step={step}
              progress={stepProgress}
              idx={idx}
              count={config.steps.length}
              currentYear={ctx.currentYear}
              onMove={(dir) => moveStep(idx, dir)}
              onChange={(patch) => updateStep(idx, patch)}
            />
          );
        })}
      </div>

      <div className="pt-3 border-t border-stone-100 dark:border-white/8 space-y-1">
        {progress.catchUpNotes.map((note) => (
          <p key={note} className="text-xs text-gray-500 dark:text-ink-50/65">{note}</p>
        ))}
        <p className="text-xs text-gray-400 dark:text-ink-50/50">Limits shown are per person — verify at irs.gov.</p>
      </div>
    </Card>
  );
}

function WaterfallStepRow({
  step,
  progress,
  idx,
  count,
  currentYear,
  onMove,
  onChange,
}: {
  step:        WaterfallStep;
  progress:    WaterfallStepProgress;
  idx:         number;
  count:       number;
  currentYear: number;
  onMove:      (direction: -1 | 1) => void;
  onChange:    (patch: Partial<WaterfallStep>) => void;
}) {
  const maxEligible = MAX_ELIGIBLE.has(step.key);
  const pct = progress.fraction != null ? Math.round(progress.fraction * 100) : 0;

  return (
    <div className={`rounded-xl border border-stone-200/70 dark:border-white/8 p-3.5 ${step.enabled ? "" : "opacity-60"}`}>
      <div className="flex items-start gap-2">
        <div className="flex flex-col shrink-0 pt-0.5">
          <button
            type="button"
            onClick={() => onMove(-1)}
            disabled={idx === 0}
            aria-label={`Move ${step.label} up`}
            className="min-w-[28px] min-h-[22px] inline-flex items-center justify-center text-gray-300 dark:text-ink-50/30 hover:text-gray-500 dark:hover:text-ink-50/65 disabled:opacity-30 text-[10px] leading-3"
          >
            ▲
          </button>
          <button
            type="button"
            onClick={() => onMove(1)}
            disabled={idx === count - 1}
            aria-label={`Move ${step.label} down`}
            className="min-w-[28px] min-h-[22px] inline-flex items-center justify-center text-gray-300 dark:text-ink-50/30 hover:text-gray-500 dark:hover:text-ink-50/65 disabled:opacity-30 text-[10px] leading-3"
          >
            ▼
          </button>
        </div>

        <div className="min-w-0 flex-1 space-y-2.5">
          <Switch
            checked={step.enabled}
            onCheckedChange={(v) => onChange({ enabled: v })}
            label={<span className="text-sm font-semibold text-brand-black dark:text-ink-50">{step.label}</span>}
          />

          {step.enabled && (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <div>
                  {progress.ytdSource === "manual" && <Badge variant="green-outline" size="xs">your entry</Badge>}
                  {progress.ytdSource === "estimated" && <Badge variant="neutral-outline" size="xs">estimated from paycheck deferrals</Badge>}
                </div>
                <span className="text-gray-500 dark:text-ink-50/65 tabular-nums">
                  {fmtCents(progress.ytdCents ?? 0)}
                  {progress.annualTargetCents != null
                    ? ` of ${fmtCents(progress.annualTargetCents)} max for ${currentYear}`
                    : " · no cap"}
                </span>
              </div>

              {progress.annualTargetCents != null && (
                <ProgressBar value={pct} height="sm" aria-label={`${step.label} progress`} />
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1">
                <MoneyInput
                  aria-label={`${step.label} — your YTD contribution`}
                  valueCents={step.manualYtdCents ?? null}
                  onChangeCents={(c) => onChange({ manualYtdCents: c })}
                  placeholder="Your YTD"
                />
                <Select
                  aria-label={`${step.label} — target type`}
                  value={step.targetMode}
                  onChange={(e) => onChange({ targetMode: e.target.value as WaterfallStep["targetMode"] })}
                >
                  {maxEligible && <option value="max">Max (IRS limit)</option>}
                  <option value="custom">Custom amount</option>
                  <option value="none">No cap</option>
                </Select>

                {step.targetMode === "custom" && (
                  <MoneyInput
                    aria-label={`${step.label} — custom target`}
                    valueCents={step.customTargetCents ?? null}
                    onChangeCents={(c) => onChange({ customTargetCents: c })}
                    placeholder="Target amount"
                  />
                )}
                {step.key === "hsa" && (
                  <Select
                    aria-label="HSA coverage"
                    value={step.hsaCoverage ?? "family"}
                    onChange={(e) => onChange({ hsaCoverage: e.target.value as "self" | "family" })}
                  >
                    <option value="self">Self-only HDHP</option>
                    <option value="family">Family HDHP</option>
                  </Select>
                )}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
