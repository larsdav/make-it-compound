"use client";

/**
 * Custom-method template builder (Sprint 4) — two panels: template metadata
 * (name, client-facing description, active toggle) and the bucket builder
 * (drag-to-reorder list with an inline editor per bucket: name, description,
 * target type/value, example-transaction chips, color-ramp picker).
 *
 * Bucket ids round-trip so existing buckets keep their identity across saves
 * (mappings + client targets stay attached). Saving never cascades onto
 * existing clients — their setup snapshots govern — except color, which is
 * read live (visual only). "Preview as client" renders the onboarding
 * allocation screen read-only.
 */

import { useMemo, useState } from "react";
import { toast } from "sonner";
import { fmtCentsRound } from "@/lib/format";
import type {
  CoachCustomTemplateResponse,
  CustomColorRampWire,
  CustomTargetTypeWire,
  CustomTemplateBucketWire,
} from "@/schemas/api/responses";

const RAMPS: readonly CustomColorRampWire[] = ["teal", "amber", "coral", "purple", "pink", "blue", "green", "gray"];

/** Design-system ramp → Tailwind families (never hardcoded hex). */
export const RAMP_STYLE: Record<CustomColorRampWire, { dot: string; chip: string; bar: string }> = {
  teal:   { dot: "bg-teal-500",    chip: "bg-teal-100 text-teal-700",       bar: "bg-teal-500" },
  amber:  { dot: "bg-amber-500",   chip: "bg-amber-100 text-amber-700",     bar: "bg-amber-500" },
  coral:  { dot: "bg-rose-400",    chip: "bg-rose-100 text-rose-700",       bar: "bg-rose-400" },
  purple: { dot: "bg-purple-500",  chip: "bg-purple-100 text-purple-700",   bar: "bg-purple-500" },
  pink:   { dot: "bg-pink-500",    chip: "bg-pink-100 text-pink-700",       bar: "bg-pink-500" },
  blue:   { dot: "bg-sky-500",     chip: "bg-sky-100 text-sky-700",         bar: "bg-sky-500" },
  green:  { dot: "bg-emerald-500", chip: "bg-emerald-100 text-emerald-700", bar: "bg-emerald-500" },
  gray:   { dot: "bg-stone-400",   chip: "bg-stone-100 text-gray-600 dark:bg-ink-750 dark:text-ink-50/80", bar: "bg-stone-400" },
};

const TARGET_TYPE_LABEL: Record<CustomTargetTypeWire, string> = {
  fixed_amount: "Fixed amount",
  percentage:   "Percentage of income",
  untargeted:   "No target",
};

const inputCls = "w-full px-3 py-2 border border-stone-200 dark:border-white/5 rounded-xl text-sm text-brand-black dark:text-ink-50 dark:bg-ink-750 focus:outline-none focus:ring-2 focus:ring-brand-green";
const labelCls = "block text-xs font-semibold text-gray-500 dark:text-ink-50/65 uppercase tracking-wider mb-1.5";
const primaryBtnCls = "px-6 py-2.5 rounded-xl bg-brand-green dark:bg-pine-deep text-white text-sm font-semibold hover:opacity-90 disabled:opacity-50 min-h-[44px]";
const secondaryBtnCls = "px-4 py-2.5 rounded-xl border border-stone-200 dark:border-white/8 text-sm font-semibold text-gray-600 dark:text-ink-50/80 hover:border-brand-green min-h-[44px]";

interface BucketDraft {
  /** Server id for existing buckets; local drafts use a `new:` key. */
  id: string | null;
  key: string;
  name: string;
  description: string;
  targetType: CustomTargetTypeWire;
  /** Dollars string for fixed_amount, integer string for percentage. */
  targetStr: string;
  examples: string[];
  exampleDraft: string;
  colorRamp: CustomColorRampWire;
}

interface TemplateShape {
  id: string;
  name: string;
  description: string | null;
  isActive: boolean;
  buckets: CustomTemplateBucketWire[];
}

function draftFromBucket(b: CustomTemplateBucketWire): BucketDraft {
  return {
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
  };
}

function newDraft(i: number): BucketDraft {
  return {
    id:           null,
    key:          `new:${crypto.randomUUID()}`,
    name:         "",
    description:  "",
    targetType:   "fixed_amount",
    targetStr:    "",
    examples:     [],
    exampleDraft: "",
    colorRamp:    RAMPS[i % RAMPS.length]!,
  };
}

function parsedTargetValue(d: BucketDraft): number | undefined {
  if (d.targetType === "untargeted") return undefined;
  const n = parseFloat(d.targetStr.replace(/[$,%]/g, ""));
  if (!Number.isFinite(n) || n < 0) return undefined;
  return d.targetType === "fixed_amount" ? Math.round(n * 100) : Math.round(n);
}

export default function CustomTemplateBuilder({ initialTemplate }: { initialTemplate: TemplateShape | null }) {
  const [name, setName] = useState(initialTemplate?.name ?? "");
  const [description, setDescription] = useState(initialTemplate?.description ?? "");
  const [isActive, setIsActive] = useState(initialTemplate?.isActive ?? true);
  const [buckets, setBuckets] = useState<BucketDraft[]>(() =>
    initialTemplate
      ? initialTemplate.buckets.filter((b) => !b.archived).map(draftFromBucket)
      : [newDraft(0), newDraft(1)],
  );
  const archivedBuckets = initialTemplate?.buckets.filter((b) => b.archived) ?? [];
  const [saving, setSaving] = useState(false);
  const [warnings, setWarnings] = useState<string[]>([]);
  /** Per-bucket "clients still use this" messages from a 409 `buckets_in_use`
   *  save (Gap 11) — renders the Remove-anyway / Cancel confirm block. */
  const [removalWarnings, setRemovalWarnings] = useState<string[] | null>(null);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [dragKey, setDragKey] = useState<string | null>(null);

  const errors = useMemo(() => {
    const out: string[] = [];
    if (!name.trim()) out.push("Give your framework a name.");
    if (buckets.length < 2) out.push("A template needs at least 2 buckets.");
    if (buckets.some((b) => !b.name.trim())) out.push("Every bucket needs a name.");
    const names = buckets.map((b) => b.name.trim().toLowerCase()).filter(Boolean);
    if (new Set(names).size !== names.length) out.push("Bucket names must be unique.");
    const pctSum = buckets
      .filter((b) => b.targetType === "percentage")
      .reduce((sum, b) => sum + (parsedTargetValue(b) ?? 0), 0);
    if (pctSum > 100) out.push(`Percentage buckets add up to ${pctSum}% — keep the total at or under 100%.`);
    for (const b of buckets) {
      if (b.targetType !== "untargeted" && parsedTargetValue(b) === undefined) {
        out.push(`"${b.name.trim() || "Untitled bucket"}" needs a target value.`);
      }
    }
    return out;
  }, [name, buckets]);

  const exampleWarning = buckets.filter((b) => b.examples.length < 3).length > 0;

  function update(key: string, patch: Partial<BucketDraft>) {
    setBuckets((prev) => prev.map((b) => (b.key === key ? { ...b, ...patch } : b)));
  }

  function addExample(key: string) {
    setBuckets((prev) => prev.map((b) => {
      if (b.key !== key) return b;
      const v = b.exampleDraft.trim();
      if (!v || b.examples.includes(v)) return { ...b, exampleDraft: "" };
      return { ...b, examples: [...b.examples, v], exampleDraft: "" };
    }));
  }

  function removeExample(key: string, example: string) {
    setBuckets((prev) => prev.map((b) =>
      b.key === key ? { ...b, examples: b.examples.filter((e) => e !== example) } : b,
    ));
  }

  function removeBucket(key: string) {
    setBuckets((prev) => prev.filter((b) => b.key !== key));
  }

  function moveTo(targetKey: string) {
    if (!dragKey || dragKey === targetKey) return;
    setBuckets((prev) => {
      const from = prev.findIndex((b) => b.key === dragKey);
      const to = prev.findIndex((b) => b.key === targetKey);
      if (from < 0 || to < 0) return prev;
      const next = [...prev];
      const [moved] = next.splice(from, 1);
      next.splice(to, 0, moved!);
      return next;
    });
  }

  async function save(acknowledgeRemovals = false) {
    setSaving(true);
    setWarnings([]);
    try {
      const res = await fetch("/api/coach/settings/methodology/custom", {
        method:  "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name:        name.trim(),
          description: description.trim(),
          is_active:   isActive,
          acknowledge_removals: acknowledgeRemovals,
          buckets: buckets.map((b, i) => ({
            ...(b.id ? { id: b.id } : {}),
            name:                 b.name.trim(),
            description:          b.description.trim() || undefined,
            target_type:          b.targetType,
            ...(b.targetType !== "untargeted" ? { target_value: parsedTargetValue(b) } : {}),
            example_transactions: b.examples,
            color_ramp:           b.colorRamp,
            sort_order:           i,
          })),
        }),
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => null)) as
          | { error?: string; code?: string; issues?: string[] }
          | null;
        // Removing buckets clients use needs an explicit confirm (Gap 11) —
        // show who's affected and let the coach remove anyway or cancel.
        if (res.status === 409 && data?.code === "buckets_in_use") {
          setRemovalWarnings(data.issues ?? []);
          return;
        }
        toast.error(data?.error ?? "Couldn't save your template. Please try again.");
        return;
      }
      setRemovalWarnings(null);
      const body = (await res.json()) as CoachCustomTemplateResponse;
      setWarnings(body.warnings ?? []);
      if (body.template) {
        setBuckets(body.template.buckets.filter((b) => !b.archived).map(draftFromBucket));
      }
      toast.success("Template saved");
    } catch {
      toast.error("Couldn't reach the server. Please try again.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="grid lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] gap-6 items-start">
      {/* ── Left panel: template metadata ── */}
      <section className="bg-white dark:bg-ink-800 rounded-2xl border border-stone-200/70 dark:border-white/8 shadow-sm p-6 space-y-5">
        <div>
          <label htmlFor="tpl-name" className={labelCls}>Framework name</label>
          <input
            id="tpl-name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="e.g. The 7-Bucket Framework"
            className={inputCls}
          />
        </div>
        <div>
          <label htmlFor="tpl-desc" className={labelCls}>Description (shown to clients in onboarding)</label>
          <textarea
            id="tpl-desc"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            rows={6}
            placeholder="Explain your framework in your own words — clients see this on the introduction screen."
            className={inputCls}
          />
        </div>
        <div className="flex items-start justify-between gap-4">
          <div>
            <p className="text-sm font-bold text-brand-black dark:text-ink-50">Active</p>
            <p className="text-xs text-gray-500 dark:text-ink-50/65 leading-relaxed">
              Inactive: clients already set up keep working; new signups can&apos;t start on this template.
            </p>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={isActive}
            aria-label="Template active"
            onClick={() => setIsActive((v) => !v)}
            className={`relative shrink-0 h-7 w-12 rounded-full transition-colors min-h-[28px] ${
              isActive ? "bg-brand-green dark:bg-pine-deep" : "bg-stone-300 dark:bg-ink-700"
            }`}
          >
            {/* left-0.5 anchor — same centered-static-position overflow fix as
                MethodologySettingsForm's toggle. */}
            <span
              className={`absolute left-0.5 top-0.5 h-6 w-6 rounded-full bg-white shadow transition-transform ${
                isActive ? "translate-x-5" : "translate-x-0"
              }`}
              aria-hidden
            />
          </button>
        </div>
        {!isActive && initialTemplate && (
          <p className="text-xs text-amber-700 dark:text-brand-gold-light rounded-xl bg-amber-50 dark:bg-ink-750 border border-amber-200 dark:border-white/8 p-3">
            While inactive, new clients can&apos;t be onboarded onto your custom method. Existing clients are unaffected.
          </p>
        )}

        {/* Validation + warnings */}
        {errors.length > 0 && (
          <ul className="space-y-1" role="alert">
            {errors.map((e) => (
              <li key={e} className="text-xs text-rose-600 dark:text-rose-400">• {e}</li>
            ))}
          </ul>
        )}
        {warnings.map((w) => (
          <p key={w} className="text-xs text-amber-700 dark:text-brand-gold-light">⚠ {w}</p>
        ))}
        {exampleWarning && (
          <p className="text-xs text-gray-500 dark:text-ink-50/65">
            Tip: at least 3 example transactions per bucket makes automatic sorting much more accurate.
          </p>
        )}

        {/* Removing buckets clients use — explicit confirm (Gap 11) */}
        {removalWarnings !== null && (
          <div className="rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900/40 p-4 space-y-3" role="alert">
            <p className="text-sm font-semibold text-amber-800 dark:text-amber-200">
              Clients are still using buckets you&apos;re removing
            </p>
            <ul className="space-y-1">
              {removalWarnings.map((w) => (
                <li key={w} className="text-xs text-amber-800 dark:text-amber-200 leading-relaxed">• {w}</li>
              ))}
            </ul>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => void save(true)}
                disabled={saving}
                className="px-3 py-2 rounded-lg text-xs font-semibold bg-amber-600 text-white hover:opacity-90 transition-opacity disabled:opacity-50 min-h-[36px]"
              >
                {saving ? "Saving…" : "Remove anyway"}
              </button>
              <button
                type="button"
                onClick={() => setRemovalWarnings(null)}
                disabled={saving}
                className="px-3 py-2 rounded-lg text-xs font-semibold text-amber-800 dark:text-amber-200 hover:bg-amber-100 dark:hover:bg-amber-900/30 transition-colors disabled:opacity-50 min-h-[36px]"
              >
                Cancel
              </button>
            </div>
          </div>
        )}

        <div className="flex items-center gap-2 pt-1">
          <button type="button" onClick={() => void save()} disabled={saving || errors.length > 0} className={primaryBtnCls}>
            {saving ? "Saving…" : "Save template"}
          </button>
          <button type="button" onClick={() => setPreviewOpen(true)} disabled={errors.length > 0} className={secondaryBtnCls}>
            Preview as client
          </button>
        </div>
      </section>

      {/* ── Right panel: bucket builder ── */}
      <section className="space-y-3">
        {buckets.map((b) => (
          <div
            key={b.key}
            draggable
            onDragStart={() => setDragKey(b.key)}
            onDragEnd={() => setDragKey(null)}
            onDragOver={(e) => { e.preventDefault(); moveTo(b.key); }}
            className={`bg-white dark:bg-ink-800 rounded-2xl border border-stone-200/70 dark:border-white/8 shadow-sm p-5 ${
              dragKey === b.key ? "opacity-60 ring-2 ring-brand-green/40" : ""
            }`}
          >
            <div className="flex items-center gap-2 mb-3">
              <span className="cursor-grab text-gray-400 dark:text-ink-50/45 select-none px-1" title="Drag to reorder" aria-hidden>⠿</span>
              <span className={`h-3 w-3 rounded-full ${RAMP_STYLE[b.colorRamp].dot}`} aria-hidden />
              <input
                aria-label="Bucket name"
                value={b.name}
                onChange={(e) => update(b.key, { name: e.target.value })}
                placeholder="Bucket name (e.g. Joy fund)"
                className={`${inputCls} font-semibold flex-1`}
              />
              <button
                type="button"
                onClick={() => removeBucket(b.key)}
                aria-label={`Delete ${b.name || "bucket"}`}
                className="text-xs font-semibold text-gray-400 dark:text-ink-50/45 hover:text-rose-600 dark:hover:text-rose-400 px-2 min-h-[36px]"
              >
                Delete
              </button>
            </div>

            <input
              aria-label="Bucket description"
              value={b.description}
              onChange={(e) => update(b.key, { description: e.target.value })}
              placeholder="Helper text clients see (optional)"
              className={`${inputCls} mb-3`}
            />

            <div className="grid sm:grid-cols-2 gap-3 mb-3">
              <div>
                <label htmlFor={`tt-${b.key}`} className={labelCls}>Target type</label>
                <select
                  id={`tt-${b.key}`}
                  value={b.targetType}
                  onChange={(e) => update(b.key, { targetType: e.target.value as CustomTargetTypeWire, targetStr: "" })}
                  className={inputCls}
                >
                  {(Object.keys(TARGET_TYPE_LABEL) as CustomTargetTypeWire[]).map((t) => (
                    <option key={t} value={t}>{TARGET_TYPE_LABEL[t]}</option>
                  ))}
                </select>
              </div>
              {b.targetType !== "untargeted" && (
                <div>
                  <label htmlFor={`tv-${b.key}`} className={labelCls}>
                    {b.targetType === "fixed_amount" ? "Target $/month" : "Target % of income"}
                  </label>
                  <input
                    id={`tv-${b.key}`}
                    inputMode="decimal"
                    value={b.targetStr}
                    onChange={(e) => update(b.key, { targetStr: e.target.value })}
                    placeholder={b.targetType === "fixed_amount" ? "$0.00" : "0–100"}
                    className={inputCls}
                  />
                </div>
              )}
            </div>

            {/* Example-transaction chips */}
            <p className={labelCls}>Example transactions (3+ recommended)</p>
            <div className="flex flex-wrap items-center gap-1.5 mb-3">
              {b.examples.map((ex) => (
                <span key={ex} className="inline-flex items-center gap-1 px-2 py-1 rounded-full text-xs font-semibold bg-stone-100 text-gray-600 dark:bg-ink-750 dark:text-ink-50/80">
                  {ex}
                  <button
                    type="button"
                    onClick={() => removeExample(b.key, ex)}
                    aria-label={`Remove example ${ex}`}
                    className="text-gray-400 dark:text-ink-50/45 hover:text-rose-600"
                  >
                    ×
                  </button>
                </span>
              ))}
              <input
                aria-label="Add example transaction"
                value={b.exampleDraft}
                onChange={(e) => update(b.key, { exampleDraft: e.target.value })}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === ",") { e.preventDefault(); addExample(b.key); }
                }}
                onBlur={() => addExample(b.key)}
                placeholder="Type and press Enter…"
                className="px-2 py-1 border border-stone-200 dark:border-white/5 rounded-full text-xs dark:bg-ink-750 text-brand-black dark:text-ink-50 focus:outline-none focus:ring-2 focus:ring-brand-green min-h-[28px] w-44"
              />
            </div>

            {/* Color ramp picker */}
            <p className={labelCls}>Color</p>
            <div className="flex items-center gap-2" role="radiogroup" aria-label={`Color for ${b.name || "bucket"}`}>
              {RAMPS.map((ramp) => (
                <button
                  key={ramp}
                  type="button"
                  role="radio"
                  aria-checked={b.colorRamp === ramp}
                  aria-label={ramp}
                  onClick={() => update(b.key, { colorRamp: ramp })}
                  className={`h-7 w-7 rounded-full ${RAMP_STYLE[ramp].dot} ${
                    b.colorRamp === ramp ? "ring-2 ring-offset-2 ring-brand-green dark:ring-offset-ink-800" : "opacity-70 hover:opacity-100"
                  }`}
                />
              ))}
            </div>
          </div>
        ))}

        {archivedBuckets.length > 0 && (
          <p className="text-xs text-gray-500 dark:text-ink-50/65 px-1">
            Archived buckets (kept for historical transactions): {archivedBuckets.map((b) => b.name).join(", ")}
          </p>
        )}

        <button
          type="button"
          onClick={() => setBuckets((prev) => [...prev, newDraft(prev.length)])}
          className={`${secondaryBtnCls} w-full`}
        >
          ＋ Add bucket
        </button>
      </section>

      {previewOpen && (
        <ClientPreviewModal
          templateName={name.trim() || "Your framework"}
          description={description.trim()}
          buckets={buckets}
          onClose={() => setPreviewOpen(false)}
        />
      )}
    </div>
  );
}

/** Read-only mock of the client onboarding allocation screen — no save, no
 *  real setup. */
function ClientPreviewModal({
  templateName,
  description,
  buckets,
  onClose,
}: {
  templateName: string;
  description: string;
  buckets: BucketDraft[];
  onClose: () => void;
}) {
  const SAMPLE_INCOME_CENTS = 5_000_00;
  return (
    <div className="fixed inset-0 z-50" role="dialog" aria-modal="true" aria-label="Preview as client">
      <button type="button" aria-label="Close preview" onClick={onClose} className="absolute inset-0 bg-black/40 cursor-default" />
      <div className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 w-full max-w-lg max-h-[85vh] overflow-y-auto bg-white dark:bg-ink-800 rounded-2xl shadow-xl p-6">
        <div className="flex items-center justify-between mb-4">
          <span className="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-semibold bg-stone-100 text-gray-600 dark:bg-ink-750 dark:text-ink-50/80">
            Preview · what clients will see
          </span>
          <button type="button" onClick={onClose} className="text-sm font-semibold text-gray-500 dark:text-ink-50/65 hover:text-brand-black dark:hover:text-ink-50 min-h-[36px] px-2">
            Close
          </button>
        </div>
        <h2 className="text-xl font-bold text-brand-black dark:text-ink-50 mb-1">Your coach uses {templateName}</h2>
        {description && (
          <p className="text-sm text-gray-500 dark:text-ink-50/65 mb-4 whitespace-pre-line">{description}</p>
        )}
        <p className="text-xs font-semibold text-gray-500 dark:text-ink-50/65 uppercase tracking-wider mb-2">
          Here&apos;s how it works — sample on a $5,000/mo income
        </p>
        <ul className="space-y-2">
          {buckets.map((b) => {
            const v = parsedTargetValue(b);
            const cents = b.targetType === "fixed_amount" && v !== undefined
              ? v
              : b.targetType === "percentage" && v !== undefined
                ? Math.round((SAMPLE_INCOME_CENTS * v) / 100)
                : null;
            return (
              <li key={b.key} className="rounded-xl border border-stone-200 dark:border-white/5 p-3">
                <p className="text-sm font-bold text-brand-black dark:text-ink-50 flex items-center gap-2">
                  <span className={`h-2.5 w-2.5 rounded-full ${RAMP_STYLE[b.colorRamp].dot}`} aria-hidden />
                  {b.name || "Untitled bucket"}
                  <span className="ml-auto font-semibold">
                    {cents !== null ? `${fmtCentsRound(cents)}/mo` : "You choose"}
                    {b.targetType === "percentage" && v !== undefined && (
                      <span className="text-xs font-normal text-gray-500 dark:text-ink-50/65"> ({v}%)</span>
                    )}
                  </span>
                </p>
                {b.description && (
                  <p className="text-xs text-gray-500 dark:text-ink-50/65 mt-1">{b.description}</p>
                )}
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
}
