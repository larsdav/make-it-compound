"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { createCategory, updateCategory, archiveCategory } from "@/app/(app)/actions";
import Input from "@/components/ui/Input";
import Button from "@/components/ui/Button";
import Alert from "@/components/ui/Alert";
import Card from "@/components/ui/Card";
import EmptyState from "@/components/ui/EmptyState";
import { toastActionError } from "@/lib/errors/stale-deployment";

interface Category {
  id: string;
  name: string;
  icon: string | null;
  color: string | null;
  is_income: boolean;
  kind: string;
  flow_role: string | null;
  is_archived: boolean;
  sort_order: number;
}

/** The full set of kinds a row can carry. The UI only lets users PICK the first
 *  three; 'interest'/'reward' are system-managed (auto-created on Plaid sync) and
 *  are preserved as-is on edit so renaming "Interest paid" doesn't reclassify it. */
type CatKind = "expense" | "income" | "transfer" | "interest" | "reward";
type FlowRole = "saving" | "investing" | "debt_paydown";

const FLOW_ROLE_OPTIONS: { value: FlowRole | ""; label: string }[] = [
  { value: "",             label: "None" },
  { value: "saving",       label: "Savings" },
  { value: "investing",    label: "Investing" },
  { value: "debt_paydown", label: "Debt Paydown" },
];

function kindLabel(kind: string, isIncome: boolean): string {
  switch (kind) {
    case "income":   return "Income";
    case "transfer": return "Transfer";
    case "interest": return "Interest";
    case "reward":   return "Reward";
    default:         return isIncome ? "Income" : "Expense";
  }
}

const PRESET_COLORS = [
  "#0E5A41", "#1C8A64", "#3b82f6", "#8b5cf6", "#f59e0b",
  "#ef4444", "#ec4899", "#06b6d4", "#84cc16", "#9C6210",
];

const PRESET_ICONS = ["🏠", "🛒", "🚗", "💊", "🎬", "🍔", "☕", "✈️", "💪", "📚", "🐾", "💰", "💳", "🎁", "🏋️", "💡", "📱", "🧴"];

interface FormState {
  name: string;
  icon: string | null;
  color: string | null;
  kind: CatKind;
  flowRole: FlowRole | null;
}

const DEFAULT_FORM: FormState = { name: "", icon: "💳", color: "#3b82f6", kind: "expense", flowRole: null };

interface CategoryFormProps {
  form: FormState;
  setForm: React.Dispatch<React.SetStateAction<FormState>>;
  error: string | null;
  saving: boolean;
  editId: string | null;
  onSave: () => void;
  onCancel: () => void;
}

function CategoryForm({ form, setForm, error, saving, editId, onSave, onCancel }: CategoryFormProps) {
  const nameId = editId ? `cat-name-edit-${editId}` : "cat-name-new";
  const errId = error ? (editId ? `cat-err-edit-${editId}` : "cat-err-new") : undefined;

  return (
    <div className="bg-stone-50 dark:bg-ink-750 rounded-xl p-4 border border-stone-200 dark:border-white/5 space-y-4">
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div>
          <label htmlFor={nameId} className="block text-xs font-semibold text-gray-500 dark:text-ink-50/65 uppercase tracking-wider mb-1.5">
            Name <span className="text-rose-500" aria-hidden="true">*</span>
          </label>
          <Input
            id={nameId}
            type="text"
            value={form.name}
            onChange={e => setForm(f => ({ ...f, name: e.target.value }))}
            placeholder="e.g. Groceries"
            maxLength={50}
            aria-required="true"
            aria-describedby={errId}
            aria-invalid={!!error}
          />
        </div>
        <div>
          <p className="block text-xs font-semibold text-gray-500 dark:text-ink-50/65 uppercase tracking-wider mb-1.5" id="cat-type-label">Type</p>
          <div className="flex gap-2" role="group" aria-labelledby="cat-type-label">
            {([
              { k: "expense",  label: "Expense" },
              { k: "income",   label: "Income" },
              { k: "transfer", label: "Transfer" },
            ] as const).map(({ k, label }) => (
              <button
                key={k}
                type="button"
                // Switching away from transfer clears any wealth-building role so
                // we never leave a saving/investing tag on a non-transfer row.
                onClick={() => setForm(f => ({ ...f, kind: k, flowRole: k === "transfer" ? f.flowRole : null }))}
                aria-pressed={form.kind === k}
                className={`flex-1 py-2 rounded-xl text-sm font-medium border transition-colors ${form.kind === k ? "bg-brand-green dark:bg-pine-deep text-white border-brand-green" : "border-stone-200 dark:border-white/5 text-gray-500 dark:text-ink-50/65 hover:border-stone-300 dark:hover:border-white/15"}`}
              >
                {label}
              </button>
            ))}
          </div>
          {(form.kind === "interest" || form.kind === "reward") && (
            <p className="text-xs text-gray-400 mt-1.5">
              System type ({kindLabel(form.kind, false)}) — pick a type above to change it.
            </p>
          )}
        </div>
      </div>

      {/* Transfer categories are internal money moves, so they're excluded from
          spending + savings-rate math. An optional role tags WHERE the money is
          going for the wealth-building rollup. */}
      {form.kind === "transfer" && (
        <div>
          <p className="block text-xs font-semibold text-gray-500 dark:text-ink-50/65 uppercase tracking-wider mb-1.5" id="cat-role-label">
            Counts toward (optional)
          </p>
          <div className="flex flex-wrap gap-2" role="group" aria-labelledby="cat-role-label">
            {FLOW_ROLE_OPTIONS.map(({ value, label }) => {
              const active = (form.flowRole ?? "") === value;
              return (
                <button
                  key={value || "none"}
                  type="button"
                  onClick={() => setForm(f => ({ ...f, flowRole: value || null }))}
                  aria-pressed={active}
                  className={`px-3 py-1.5 rounded-lg text-xs font-medium border transition-colors ${active ? "bg-brand-green dark:bg-pine-deep text-white border-brand-green" : "border-stone-200 dark:border-white/5 text-gray-500 dark:text-ink-50/65 hover:border-stone-300 dark:hover:border-white/15"}`}
                >
                  {label}
                </button>
              );
            })}
          </div>
          <p className="text-xs text-gray-400 mt-1.5">
            Transfers (savings moves, card payments, brokerage contributions) are left out of spending and your savings rate.
          </p>
        </div>
      )}

      <div>
        <p className="block text-xs font-semibold text-gray-500 dark:text-ink-50/65 uppercase tracking-wider mb-1.5" id="cat-icon-label">Icon</p>
        <div className="flex flex-wrap gap-2" role="radiogroup" aria-labelledby="cat-icon-label">
          {PRESET_ICONS.map(icon => (
            <button
              key={icon}
              type="button"
              onClick={() => setForm(f => ({ ...f, icon }))}
              aria-pressed={form.icon === icon}
              aria-label={`Icon ${icon}`}
              className={`w-9 h-9 rounded-lg text-base flex items-center justify-center transition-colors ${form.icon === icon ? "bg-brand-green/10 ring-2 ring-brand-green" : "bg-white dark:bg-ink-800 border border-stone-200 dark:border-white/5 hover:border-stone-300 dark:hover:border-white/15"}`}
            >
              <span aria-hidden="true">{icon}</span>
            </button>
          ))}
        </div>
      </div>

      <div>
        <p className="block text-xs font-semibold text-gray-500 dark:text-ink-50/65 uppercase tracking-wider mb-1.5" id="cat-color-label">Color</p>
        <div className="flex flex-wrap gap-2 items-center" role="radiogroup" aria-labelledby="cat-color-label">
          {PRESET_COLORS.map(color => (
            <button
              key={color}
              type="button"
              onClick={() => setForm(f => ({ ...f, color }))}
              aria-pressed={form.color === color}
              aria-label={`Color ${color}`}
              className={`w-7 h-7 rounded-full transition-transform ${form.color === color ? "ring-2 ring-offset-2 ring-gray-400 scale-110" : ""}`}
              style={{ backgroundColor: color }}
            />
          ))}
          <label htmlFor="cat-color-custom" className="sr-only">Custom color</label>
          <input
            id="cat-color-custom"
            type="color"
            value={form.color ?? "#3b82f6"}
            onChange={e => setForm(f => ({ ...f, color: e.target.value }))}
            className="w-7 h-7 rounded-full cursor-pointer border-0 p-0 bg-transparent"
            title="Custom Color"
            aria-label="Custom color picker"
          />
        </div>
      </div>

      {error && (
        <div id={errId}>
          <Alert variant="danger">{error}</Alert>
        </div>
      )}

      <div className="flex gap-2 justify-end">
        <button
          type="button"
          onClick={onCancel}
          className="px-4 py-2 text-sm text-gray-500 dark:text-ink-50/65 hover:text-gray-700 dark:hover:text-ink-50 transition-colors"
        >
          Cancel
        </button>
        <Button
          type="button"
          variant="primary"
          size="sm"
          onClick={onSave}
          loading={saving}
        >
          {saving ? "Saving…" : editId ? "Save Changes" : "Add category"}
        </Button>
      </div>
    </div>
  );
}

export default function CategoriesManager({ categories }: { categories: Category[] }) {
  // Derive directly from props (not useState) so router.refresh() after
  // create/update/archive re-renders with the new list. The previous
  // useState(initial) latched the initial snapshot and ignored updated
  // props — the user had to hard-reload to see changes.
  const router = useRouter();
  const [showForm, setShowForm] = useState(false);
  const [editId, setEditId] = useState<string | null>(null);
  const [form, setForm] = useState<FormState>(DEFAULT_FORM);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showArchived, setShowArchived] = useState(false);

  const active = categories.filter(c => !c.is_archived);
  const archived = categories.filter(c => c.is_archived);

  function startEdit(cat: Category) {
    setEditId(cat.id);
    // Derive the form kind from the row. Income falls out of is_income for
    // legacy rows that predate the explicit kind column.
    const kind: CatKind = cat.kind === "income" || cat.kind === "transfer"
      || cat.kind === "interest" || cat.kind === "reward"
      ? cat.kind
      : cat.is_income ? "income" : "expense";
    const flowRole = (["saving", "investing", "debt_paydown"] as const)
      .includes(cat.flow_role as FlowRole) ? (cat.flow_role as FlowRole) : null;
    setForm({ name: cat.name, icon: cat.icon, color: cat.color, kind, flowRole });
    setShowForm(false);
    setError(null);
  }


  function startNew() {
    setEditId(null);
    setForm(DEFAULT_FORM);
    setShowForm(true);
    setError(null);
  }

  async function handleSave() {
    if (!form.name.trim()) { setError("Name is required"); return; }
    setSaving(true);
    setError(null);

    const payload = {
      name: form.name,
      icon: form.icon,
      color: form.color,
      kind: form.kind,
      flow_role: form.flowRole,
    };
    let result: Awaited<ReturnType<typeof updateCategory>>;
    try {
      result = editId
        ? await updateCategory(editId, payload)
        : await createCategory(payload);
    } catch (err) {
      // Server action threw — clear saving so the button isn't stuck.
      const msg = "Couldn't reach the server. Check your connection and try again.";
      setError(toastActionError(err, msg));
      setSaving(false);
      return;
    }

    if (result?.error) {
      toast.error(result.error);
      setError(result.error);
      setSaving(false);
      return;
    }

    setSaving(false);
    setEditId(null);
    setShowForm(false);
    toast.success(editId ? "Category updated" : "Category created");
    router.refresh();
  }

  async function handleArchive(id: string, archive: boolean) {
    setSaving(true);
    try {
      await archiveCategory(id, archive);
    } catch (err) {
      // Server action threw — clear saving so the row's buttons aren't stuck
      // disabled.
      setSaving(false);
      toastActionError(err, "Couldn't reach the server. Please try again.");
      return;
    }
    setSaving(false);
    if (archive) {
      // Offer a one-click undo — archiving is reversible and the action fires
      // instantly with no prior confirmation prompt.
      toast.success("Category archived", {
        action: {
          label: "Undo",
          onClick: () => { void handleArchive(id, false); },
        },
      });
    } else {
      toast.success("Category restored");
    }
    router.refresh();
  }

  function handleCancelForm() {
    setShowForm(false);
    setEditId(null);
    setError(null);
  }

  return (
    <div className="space-y-4">
      {/* Active categories */}
      <Card bordered className="overflow-hidden">
        <div className="px-6 py-4 border-b border-stone-100 dark:border-white/8 flex items-center justify-between">
          <h2 className="text-sm font-bold text-brand-black dark:text-ink-50">Active Categories</h2>
          <button
            type="button"
            onClick={startNew}
            className="flex items-center gap-1.5 text-xs font-semibold text-brand-green hover:text-brand-green/80 transition-colors"
          >
            <span className="text-base leading-none">+</span> Add Category
          </button>
        </div>

        {showForm && !editId && (
          <div className="px-6 py-4 border-b border-stone-100 dark:border-white/8">
            <CategoryForm form={form} setForm={setForm} error={error} saving={saving} editId={editId} onSave={handleSave} onCancel={handleCancelForm} />
          </div>
        )}

        {active.length === 0 && !showForm ? (
          <EmptyState
            title="No categories yet"
            description="Create a category to organize spending exactly how you think about it, beyond what we detect automatically."
            action={
              <Button variant="primary" size="sm" onClick={startNew}>
                Add a category
              </Button>
            }
          />
        ) : (
          <div className="divide-y divide-stone-50 dark:divide-white/8">
            {active.map(cat => (
              <div key={cat.id}>
                {editId === cat.id ? (
                  <div className="px-6 py-4">
                    <CategoryForm form={form} setForm={setForm} error={error} saving={saving} editId={editId} onSave={handleSave} onCancel={handleCancelForm} />
                  </div>
                ) : (
                  <div className="px-6 py-3.5 flex items-center gap-3">
                    <div
                      className="w-9 h-9 rounded-xl flex items-center justify-center text-base shrink-0"
                      style={{ backgroundColor: `${cat.color}18` }}
                    >
                      {cat.icon}
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-medium text-brand-black dark:text-ink-50">{cat.name}</p>
                      <p className="text-xs text-gray-500 dark:text-ink-50/65">
                        {kindLabel(cat.kind, cat.is_income)}
                        {cat.flow_role && (
                          <> · {FLOW_ROLE_OPTIONS.find(o => o.value === cat.flow_role)?.label ?? cat.flow_role}</>
                        )}
                      </p>
                    </div>
                    <div
                      className="w-4 h-4 rounded-full shrink-0"
                      style={{ backgroundColor: cat.color ?? undefined }}
                    />
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={() => startEdit(cat)}
                        className="px-2.5 py-1.5 text-xs text-gray-500 dark:text-ink-50/65 hover:text-brand-black dark:hover:text-ink-50 rounded-lg hover:bg-stone-50 dark:hover:bg-ink-750 transition-colors"
                      >
                        Edit
                      </button>
                      <button
                        type="button"
                        onClick={() => handleArchive(cat.id, true)}
                        disabled={saving}
                        className="px-2.5 py-1.5 text-xs text-gray-500 dark:text-ink-50/65 hover:text-rose-500 rounded-lg hover:bg-rose-50 dark:hover:bg-rose-950/30 transition-colors disabled:opacity-50"
                      >
                        Archive
                      </button>
                    </div>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </Card>

      {/* Archived categories */}
      {archived.length > 0 && (
        <Card bordered className="overflow-hidden">
          <button
            type="button"
            onClick={() => setShowArchived(v => !v)}
            className="w-full px-6 py-4 flex items-center justify-between text-sm font-bold text-gray-500 dark:text-ink-50/65 hover:text-gray-600 dark:hover:text-ink-50/80 transition-colors"
          >
            <span>Archived ({archived.length})</span>
            <svg
              className={`w-4 h-4 transition-transform ${showArchived ? "rotate-180" : ""}`}
              fill="none" stroke="currentColor" viewBox="0 0 24 24"
            >
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
            </svg>
          </button>
          {showArchived && (
            <div className="divide-y divide-stone-50 dark:divide-white/8">
              {archived.map(cat => (
                <div key={cat.id} className="px-6 py-3.5 flex items-center gap-3 opacity-60">
                  <div
                    className="w-9 h-9 rounded-xl flex items-center justify-center text-base shrink-0"
                    style={{ backgroundColor: `${cat.color}18` }}
                  >
                    {cat.icon}
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-medium text-brand-black dark:text-ink-50 line-through">{cat.name}</p>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleArchive(cat.id, false)}
                    disabled={saving}
                    className="px-2.5 py-1.5 text-xs text-gray-500 dark:text-ink-50/65 hover:text-brand-green rounded-lg hover:bg-stone-50 dark:hover:bg-ink-750 transition-colors disabled:opacity-50"
                  >
                    Restore
                  </button>
                </div>
              ))}
            </div>
          )}
        </Card>
      )}
    </div>
  );
}
