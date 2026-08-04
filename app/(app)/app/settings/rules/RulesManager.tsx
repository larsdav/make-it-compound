"use client";

import { brand } from "@/lib/brand";
import { useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { createCategoryRule, deleteCategoryRule, applyCategorizationRules } from "@/app/(app)/actions";
import CategoryOptions from "@/components/app/CategoryOptions";
import { recordRecentCategory } from "@/lib/ui/category-sort";
import { fmtCents } from "@/lib/format";
import { normalizeMerchant } from "@/lib/merchants/normalize";
import { isPaymentNetwork } from "@/lib/merchants/variable-spend";
import type { AnalyzedRule, RuleAnalysis, RuleIssue } from "@/lib/categories/rule-conflicts";
import Input from "@/components/ui/Input";
import Select from "@/components/ui/Select";
import Button from "@/components/ui/Button";
import Alert from "@/components/ui/Alert";
import Card from "@/components/ui/Card";
import EmptyState from "@/components/ui/EmptyState";
import Dialog from "@/components/ui/Dialog";
import { toastActionError } from "@/lib/errors/stale-deployment";

type Category = { id: string; name: string; icon: string | null; color: string | null; is_income: boolean };

const MATCH_LABELS: Record<string, string> = { contains: "contains", startsWith: "starts with", startswith: "starts with", exact: "exactly matches" };

const inputCls =
  "px-3 py-2 border border-stone-200 dark:border-white/5 rounded-xl text-sm bg-white dark:bg-ink-750 text-brand-black dark:text-ink-50 focus:outline-none focus:ring-2 focus:ring-brand-green";

/** Parse a dollar string ("325", "325.50", "$1,234.99") to integer cents, or null. */
function dollarsToCents(raw: string): number | null {
  const cleaned = raw.replace(/[$,\s]/g, "");
  if (!cleaned) return null;
  const n = Number(cleaned);
  if (!Number.isFinite(n) || n <= 0) return null;
  return Math.round(n * 100);
}

export default function RulesManager({
  analysis,
  categories,
}: {
  analysis: RuleAnalysis;
  categories: Category[];
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [pattern, setPattern] = useState("");
  const [matchType, setMatchType] = useState("contains");
  const [categoryId, setCategoryId] = useState("");
  const [amount, setAmount] = useState("");
  const [saving, setSaving] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);
  // Styled delete confirmation — guards against accidental rule removal.
  const [deleteConfirmId, setDeleteConfirmId] = useState<string | null>(null);

  const catById = useMemo(() => new Map(categories.map((c) => [c.id, c])), [categories]);

  // Live hint: if the typed pattern is a payment network, an amount is required.
  const typedNormalized = normalizeMerchant(pattern);
  const typedIsWire = isPaymentNetwork(typedNormalized);
  const amountCents = dollarsToCents(amount);
  const wireNeedsAmount = typedIsWire && amountCents == null;

  const totalRules =
    analysis.smartRules.length + analysis.groups.reduce((n, g) => n + g.rules.length, 0);

  async function handleAdd(e: React.FormEvent) {
    e.preventDefault();
    if (!pattern.trim()) { setAddError("Merchant pattern is required"); return; }
    if (!categoryId) { setAddError("Please select a category"); return; }
    if (amount.trim() && amountCents == null) { setAddError("Enter a valid dollar amount, or leave it blank."); return; }
    if (wireNeedsAmount) { setAddError("Payment apps like Venmo need an exact amount — otherwise the rule never matches."); return; }
    setAddError(null);
    setSaving(true);
    let result: Awaited<ReturnType<typeof createCategoryRule>>;
    try {
      result = await createCategoryRule({
        pattern: pattern.trim(),
        match_type: matchType,
        category_id: categoryId,
        amount_cents: amountCents,
      });
    } catch (err) {
      // Server action threw — clear saving so the Add button isn't stuck.
      setSaving(false);
      toastActionError(err, "Couldn't reach the server. Check your connection and try again.");
      return;
    }
    setSaving(false);
    if (result?.error) { toast.error(result.error); return; }
    toast.success("Rule added");
    setPattern(""); setCategoryId(""); setAmount("");
    router.refresh();
  }

  async function handleDelete(id: string) {
    setDeleteConfirmId(null);
    let result: Awaited<ReturnType<typeof deleteCategoryRule>>;
    try {
      result = await deleteCategoryRule(id);
    } catch (err) {
      toastActionError(err, "Couldn't reach the server. Please try again.");
      return;
    }
    if (result?.error) toast.error(result.error);
    else { toast.success("Rule deleted"); router.refresh(); }
  }

  function handleApply() {
    startTransition(async () => {
      try {
        const r = await applyCategorizationRules();
        toast.success(`Applied rules to ${r.applied} transaction${r.applied !== 1 ? "s" : ""}`, {
          description: r.applied === 0 ? "No uncategorized transactions matched." : undefined,
        });
        router.refresh();
      } catch (err) {
        // Without this the transition settles but the user gets no feedback.
        toastActionError(err, "Couldn't apply rules. Check your connection and try again.");
      }
    });
  }

  return (
    <div className="space-y-6">
      {/* Issue summary */}
      {(analysis.errorCount > 0 || analysis.warningCount > 0) && (
        <Alert variant="warning" title="Some rules need attention">
          <ul className="list-disc list-inside space-y-0.5">
            {analysis.errorCount > 0 && (
              <li>
                {analysis.errorCount} rule{analysis.errorCount !== 1 ? "s" : ""} will never match — most often a
                Venmo/Zelle rule with no amount. Add the exact amount or delete it.
              </li>
            )}
            {analysis.warningCount > 0 && (
              <li>
                {analysis.warningCount} rule{analysis.warningCount !== 1 ? "s" : ""} conflict with another rule for the
                same merchant. Keep one so categorization is predictable.
              </li>
            )}
          </ul>
        </Alert>
      )}

      {/* Add rule form */}
      <Card bordered className="p-6">
        <h2 className="text-sm font-bold text-gray-500 dark:text-ink-50/65 uppercase tracking-widest mb-4">New Rule</h2>
        <form onSubmit={handleAdd} className="flex flex-wrap gap-3 items-end" noValidate aria-label="New categorization rule">
          <div className="flex-1 min-w-40">
            <label htmlFor="rule-pattern" className="block text-xs font-medium text-gray-500 dark:text-ink-50/65 mb-1">
              If merchant name… <span className="text-rose-500" aria-hidden="true">*</span>
            </label>
            <Input
              id="rule-pattern"
              value={pattern}
              onChange={e => { setPattern(e.target.value); setAddError(null); }}
              placeholder="e.g. Amazon, Whole Foods"
              aria-required="true"
              aria-describedby={addError ? "rule-add-err" : undefined}
              aria-invalid={!!addError && !pattern.trim()}
            />
          </div>
          <div>
            <label htmlFor="rule-match-type" className="block text-xs font-medium text-gray-500 dark:text-ink-50/65 mb-1">Match Type</label>
            <Select id="rule-match-type" value={matchType} onChange={e => setMatchType(e.target.value)}>
              <option value="contains">contains</option>
              <option value="startsWith">starts with</option>
              <option value="exact">exactly matches</option>
            </Select>
          </div>
          <div className="w-32">
            <label htmlFor="rule-amount" className="block text-xs font-medium text-gray-500 dark:text-ink-50/65 mb-1">
              Amount {typedIsWire ? <span className="text-rose-500" aria-hidden="true">*</span> : <span className="text-gray-400">(optional)</span>}
            </label>
            <input
              id="rule-amount"
              value={amount}
              onChange={e => { setAmount(e.target.value); setAddError(null); }}
              inputMode="decimal"
              placeholder="$ any"
              aria-describedby="rule-amount-hint"
              className={`${inputCls} w-full ${wireNeedsAmount ? "ring-2 ring-amber-400" : ""}`}
            />
          </div>
          <div className="flex-1 min-w-40">
            <label htmlFor="rule-category" className="block text-xs font-medium text-gray-500 dark:text-ink-50/65 mb-1">
              Assign category <span className="text-rose-500" aria-hidden="true">*</span>
            </label>
            <Select
              id="rule-category"
              value={categoryId}
              onChange={e => { setCategoryId(e.target.value); setAddError(null); if (e.target.value) recordRecentCategory(e.target.value); }}
              aria-required="true"
              aria-describedby={addError ? "rule-add-err" : undefined}
              aria-invalid={!!addError && !categoryId}
            >
              <option value="">Select…</option>
              <CategoryOptions categories={categories.filter(c => !c.is_income)} />
            </Select>
          </div>
          <Button
            type="submit"
            variant="primary"
            size="sm"
            loading={saving}
          >
            {saving ? "Adding…" : "Add Rule"}
          </Button>
        </form>
        <p id="rule-amount-hint" className="text-xs text-gray-400 mt-2">
          {wireNeedsAmount
            ? "Payment apps (Venmo, Zelle, Cash App, PayPal, Apple Cash) carry many kinds of charges, so a rule must target one exact amount."
            : "Leave Amount blank to match any charge from this merchant. Set it to target one exact charge (useful for recurring payments)."}
        </p>
        {addError && (
          <div id="rule-add-err" className="mt-2">
            <Alert variant="danger">{addError}</Alert>
          </div>
        )}
      </Card>

      {/* Rules list */}
      <Card bordered className="overflow-hidden">
        <div className="flex items-center justify-between px-6 py-4 border-b border-stone-100 dark:border-white/8">
          <h2 className="text-sm font-bold text-gray-500 dark:text-ink-50/65 uppercase tracking-widest">
            {totalRules} rule{totalRules !== 1 ? "s" : ""}
          </h2>
          <button
            onClick={handleApply}
            disabled={isPending || totalRules === 0}
            className="px-3 py-1.5 text-xs font-semibold bg-brand-green/10 text-brand-green rounded-xl hover:bg-brand-green/20 transition-colors disabled:opacity-50"
          >
            {isPending ? "Applying…" : "Apply Rules to Uncategorized"}
          </button>
        </div>

        {totalRules === 0 ? (
          <EmptyState
            title="No rules yet"
            description="Add one using the form above — matching transactions get categorized automatically from now on, and you can back-apply it to anything already sitting uncategorized."
          />
        ) : (
          <div className="divide-y divide-stone-100 dark:divide-white/8">
            {analysis.groups.map(group => (
              <div key={group.key} className="px-6 py-4">
                {group.rules.length > 1 && (
                  <div className="flex items-center gap-2 mb-2">
                    <span className="text-xs font-semibold text-gray-500 dark:text-ink-50/65">{group.displayName}</span>
                    {group.paymentNetwork && (
                      <span className="text-[10px] uppercase tracking-wide font-bold px-1.5 py-0.5 rounded bg-gray-100 dark:bg-ink-750 text-gray-500 dark:text-ink-50/65">
                        payment app
                      </span>
                    )}
                    {(group.hasError || group.hasWarning) && (
                      <span className={`text-[10px] uppercase tracking-wide font-bold px-1.5 py-0.5 rounded ${group.hasError ? "bg-rose-100 text-rose-700 dark:bg-rose-900/30 dark:text-rose-300" : "bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-300"}`}>
                        {group.hasError ? "needs fixing" : "conflict"}
                      </span>
                    )}
                  </div>
                )}
                <div className="space-y-2">
                  {group.rules.map(rule => (
                    <RuleRow
                      key={rule.id}
                      rule={rule}
                      category={catById.get(rule.categoryId)}
                      onDelete={() => setDeleteConfirmId(rule.id)}
                    />
                  ))}
                </div>
              </div>
            ))}
          </div>
        )}
      </Card>

      {/* Smart (auto-learned) rules */}
      {analysis.smartRules.length > 0 && (
        <Card bordered className="overflow-hidden">
          <div className="px-6 py-4 border-b border-stone-100 dark:border-white/8">
            <h2 className="text-sm font-bold text-gray-500 dark:text-ink-50/65 uppercase tracking-widest">
              Smart Rules ({analysis.smartRules.length})
            </h2>
            <p className="text-xs text-gray-400 mt-1">
              Learned automatically when you re-categorize a transaction. These match by merchant identity, so they keep working even when the name changes slightly. No amount or conflict issues apply.
            </p>
          </div>
          <div className="divide-y divide-stone-100 dark:divide-white/8">
            {analysis.smartRules.map(rule => (
              <div key={rule.id} className="px-6 py-3.5">
                <RuleRow rule={rule} category={catById.get(rule.categoryId)} onDelete={() => setDeleteConfirmId(rule.id)} smart />
              </div>
            ))}
          </div>
        </Card>
      )}

      {/* Rule delete confirmation dialog */}
      <Dialog
        open={deleteConfirmId !== null}
        onClose={() => setDeleteConfirmId(null)}
        title="Delete this rule?"
        footer={
          <>
            <Button
              type="button"
              variant="neutral"
              size="sm"
              onClick={() => setDeleteConfirmId(null)}
            >
              Cancel
            </Button>
            <Button
              type="button"
              variant="destructive"
              size="sm"
              onClick={() => deleteConfirmId && handleDelete(deleteConfirmId)}
            >
              Delete rule
            </Button>
          </>
        }
      >
        <p className="text-sm text-sage leading-relaxed">
          Deleting this rule will undo any back-applied categorization it made — affected
          transactions will need to be re-categorized manually. This cannot be undone.
        </p>
      </Dialog>
    </div>
  );
}

function issueClasses(level: RuleIssue["level"]): string {
  if (level === "error") return "bg-rose-50 text-rose-700 border border-rose-200 dark:bg-rose-900/20 dark:text-rose-300 dark:border-rose-800/50";
  if (level === "warning") return "bg-amber-50 text-amber-800 border border-amber-200 dark:bg-amber-900/20 dark:text-amber-300 dark:border-amber-800/50";
  return "bg-gray-50 text-gray-600 border border-gray-200 dark:bg-ink-750 dark:text-ink-50/65 dark:border-white/5";
}

function RuleRow({
  rule,
  category,
  onDelete,
  smart = false,
}: {
  rule: AnalyzedRule;
  category: Category | undefined;
  onDelete: () => void;
  smart?: boolean;
}) {
  const dead = !rule.fires;
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center gap-3">
        <div className={`flex-1 min-w-0 ${dead ? "opacity-60" : ""}`}>
          <p className="text-sm text-brand-black dark:text-ink-50">
            If name <span className="font-medium text-gray-500 dark:text-ink-50/65">{MATCH_LABELS[rule.matchType] ?? "contains"}</span>{" "}
            <span className="font-mono bg-stone-100 dark:bg-ink-750 px-1.5 py-0.5 rounded text-brand-black dark:text-ink-50">{rule.pattern}</span>
            {rule.amountCents != null && (
              <span className="text-gray-500 dark:text-ink-50/65"> and is exactly <span className="font-medium text-brand-black dark:text-ink-50">{fmtCents(rule.amountCents)}</span></span>
            )}
          </p>
        </div>
        {smart && (
          <span className="text-[10px] uppercase tracking-wide font-bold px-1.5 py-0.5 rounded bg-brand-green/10 text-brand-green shrink-0">
            smart
          </span>
        )}
        {category && (
          <div
            className="flex items-center gap-1.5 text-xs font-medium px-2.5 py-1 rounded-full shrink-0"
            style={{ backgroundColor: `${category.color ?? brand.inkTint60}20`, color: category.color ?? brand.inkTint60 }}
          >
            {category.icon} {category.name}
          </div>
        )}
        <button
          onClick={onDelete}
          className="p-2 text-gray-300 hover:text-rose-500 rounded-lg hover:bg-rose-50 dark:hover:bg-rose-900/20 transition-colors shrink-0 min-w-[44px] min-h-[44px] flex items-center justify-center"
          aria-label={`Delete rule: ${rule.pattern}`}
        >
          <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
          </svg>
        </button>
      </div>
      {rule.issues.map((issue, i) => (
        <p key={i} className={`text-xs rounded-lg px-2.5 py-1.5 ${issueClasses(issue.level)}`} role={issue.level === "error" ? "alert" : undefined}>
          {issue.message}
        </p>
      ))}
    </div>
  );
}
