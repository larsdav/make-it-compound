"use client";

import { brand } from "@/lib/brand";
import { startTransition, useEffect, useOptimistic, useState } from "react";
import { useRouter } from "next/navigation";
import dynamic from "next/dynamic";
import { toast } from "sonner";
import { createAccount, updateAccount, deleteAccount, renameAccount, type AccountInput } from "@/app/(app)/actions";
import { validateRequired, validateAmount, validateMask, hasErrors } from "@/lib/form-validation";
import { Sparkline } from "@/components/app/Sparkline";
import { fmtRelativeTime } from "@/lib/format";
import { logClientError } from "@/lib/log-client";
import type { ManagedRemovedAccount } from "@/components/plaid/PlaidLinkButton";
import { useFocusTrap } from "@/lib/hooks/useFocusTrap";
import Input from "@/components/ui/Input";
import Select from "@/components/ui/Select";
import StateSelect from "@/components/ui/StateSelect";
import Button from "@/components/ui/Button";
import Alert from "@/components/ui/Alert";
import Card from "@/components/ui/Card";
import EmptyState from "@/components/ui/EmptyState";
import SegmentedControl from "@/components/ui/SegmentedControl";
import ConfirmDialog from "@/components/ui/ConfirmDialog";
import HomeValuePanel, { type HomeValueState } from "./HomeValuePanel";
import AddHomeForm from "./AddHomeForm";
import { formatHomeValueAddress } from "@/lib/home-value/provider";
import { isLiabilityAccount, TAX_TREATMENTS, type TaxTreatment } from "@/schemas/domain/account";
import { toastActionError } from "@/lib/errors/stale-deployment";
import {
  type AccountFormConfig,
  type AddKind,
  capitalize,
  ADD_FORM_CONFIG,
  INVESTMENT_CONFIG,
  editConfigForAccount,
  parseStoredAddress,
} from "./account-form-config";

// react-plaid-link is ~490 KB minified. Keep it out of the /app/accounts
// initial bundle so LCP isn't paying for a chunk that only fires when the
// user clicks "Connect a bank".
const PlaidLinkButton = dynamic(
  () => import("@/components/plaid/PlaidLinkButton").then(m => m.PlaidLinkButton),
  {
    ssr: false,
    loading: () => (
      <button
        type="button"
        disabled
        className="px-4 py-2.5 bg-brand-green dark:bg-pine-deep text-white rounded-xl text-sm font-semibold opacity-50"
      >
        Connect a Bank
      </button>
    ),
  },
);

type Account = {
  id: string;
  user_id: string;       // ownership — used to hide mutation buttons on shared household rows
  name: string;
  mask: string | null;
  type: string;
  subtype: string;
  institution_name: string | null;
  current_balance_cents: number;
  available_balance_cents: number | null;
  is_manual: boolean;
  /** 30-day reconstructed daily ending balance (oldest → newest). Server-
   *  computed in app/(app)/app/accounts/page.tsx. May be omitted for
   *  brand-new accounts with no txn history. */
  sparkline?: number[];
  /** ISO timestamp of the most recent Plaid sync for this account's item,
   *  or null for manual accounts. */
  last_synced_at?: string | null;
  /** Home-value (AVM) link state for a manual property account; null when not
   *  linked. Only populated when the integration is enabled. */
  homeValue?: HomeValueState | null;
  /** Decrypted street address for a manual property account (plain, editable
   *  attribute — independent of the AVM link). Null/absent for non-property or
   *  when no address is on file. */
  address?: string | null;
  /** Tax bucket (migration 0143) — orthogonal to type/subtype. Null/absent =
   *  untagged. Drives net-worth tax buckets and the HSA vault. */
  tax_treatment?: string | null;
};

type FieldErrors = {
  name: string | null;
  mask: string | null;
  current_balance: string | null;
  available_balance: string | null;
};

type GroupBy = "institution" | "type";

const TYPES = ["depository", "credit", "loan", "investment", "other"];
// "property" is intentionally NOT here — homes are added via the dedicated
// "Add a home" flow (address-first, auto-tracked), not this generic picker.
const SUBTYPES = ["checking", "savings", "credit card", "auto", "mortgage", "student", "money market", "vehicle", "other"];

// Type-based grouping buckets (the "By type" lens). Order is intentional:
// liquid cash first, then long-term assets, then liabilities.
const TYPE_GROUPS: { label: string; types: string[]; emoji: string }[] = [
  { label: "Cash",         types: ["depository"], emoji: "💵" },
  { label: "Investments",  types: ["investment"], emoji: "📈" },
  { label: "Credit Cards", types: ["credit"],     emoji: "💳" },
  { label: "Loans",        types: ["loan"],       emoji: "🏦" },
  { label: "Other",        types: ["other"],      emoji: "📁" },
];

const inputCls = "w-full px-3 py-2 border border-stone-200 dark:border-white/5 rounded-xl text-sm text-brand-black dark:text-ink-50 placeholder:text-gray-400 dark:placeholder:text-ink-50/50 focus:outline-none focus:ring-2 focus:ring-brand-green bg-white dark:bg-ink-750";
const inputErrCls = "w-full px-3 py-2 border border-rose-400 rounded-xl text-sm text-brand-black dark:text-ink-50 placeholder:text-gray-400 dark:placeholder:text-ink-50/50 focus:outline-none focus:ring-2 focus:ring-rose-400 bg-white dark:bg-ink-750";
const labelCls = "block text-xs font-semibold text-gray-500 dark:text-ink-50/65 mb-1";
const errCls = "text-xs text-rose-600 mt-1";

// Human labels for the tax_treatment picker (migration 0143). Keyed off the
// canonical TAX_TREATMENTS tuple so a new value fails typecheck here until
// it gets a label.
const TAX_TREATMENT_LABELS: Record<TaxTreatment, string> = {
  taxable:     "Taxable (brokerage)",
  traditional: "Pre-tax retirement (401k, Trad IRA)",
  roth:        "Roth (tax-free growth)",
  hsa:         "HSA",
  "529":       "529 education",
  cash:        "Cash (checking / savings)",
};

const SUBTYPE_COLOR: Record<string, string> = {
  checking:      "bg-blue-50 text-blue-700 dark:bg-blue-950/40 dark:text-blue-300",
  savings:       "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300",
  "credit card": "bg-rose-50 text-rose-700 dark:bg-rose-950/40 dark:text-rose-300",
  auto:          "bg-amber-50 text-amber-700 dark:bg-amber-950/40 dark:text-amber-300",
  mortgage:      "bg-amber-50 text-amber-700 dark:bg-amber-950/40 dark:text-amber-300",
  student:       "bg-purple-50 text-purple-700 dark:bg-purple-950/40 dark:text-purple-300",
  property:      "bg-teal-50 text-teal-700 dark:bg-teal-950/40 dark:text-teal-300",
  vehicle:       "bg-sky-50 text-sky-700 dark:bg-sky-950/40 dark:text-sky-300",
};

function fmt(cents: number) {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(cents / 100);
}

// Renders a timestamp formatted in the user's local timezone. The Worker SSRs
// in UTC, so we render nothing until mount and then swap in the local-tz
// string — avoids a visible flip from UTC → local on hydration.
function ClientTimestamp({
  iso,
  mode,
  className,
  prefix,
}: {
  iso: string;
  mode: "relative" | "full";
  className?: string;
  prefix?: string;
}) {
  const [mounted, setMounted] = useState(false);
  // Hydration-safe mount flag — the alternative (useSyncExternalStore) is heavier
  // than the rule's perf concern in a render-once leaf node.
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => { setMounted(true); }, []);
  if (!mounted) return <span className={className} />;
  const text = mode === "relative" ? fmtRelativeTime(iso) : new Date(iso).toLocaleString();
  return (
    <span className={className} title={mode === "relative" ? new Date(iso).toLocaleString() : undefined}>
      {prefix ? `${prefix} ${text}` : text}
    </span>
  );
}

/**
 * Fold the split property-address inputs (street + City/State/ZIP — the layout
 * mirrored from the AVM "Track this home" form) back into the single `address`
 * string the server stores. Mutates the FormData in place; a no-op for every
 * non-property form (which never renders the `address_line1` field).
 */
function coalesceAddressFields(fd: FormData) {
  if (!fd.has("address_line1")) return;
  const combined = formatHomeValueAddress({
    line1: ((fd.get("address_line1") as string) ?? "").trim(),
    city: ((fd.get("address_city") as string) ?? "").trim(),
    state: ((fd.get("address_state") as string) ?? "").trim(),
    postalCode: ((fd.get("address_zip") as string) ?? "").trim(),
  });
  fd.set("address", combined);
  for (const k of ["address_line1", "address_city", "address_state", "address_zip"]) fd.delete(k);
}

function AccountForm({
  id: formId,
  initial,
  onCancel,
  saving,
  fieldErrors,
  onChange,
  config,
}: {
  id: string;
  initial?: Partial<Account>;
  onCancel: () => void;
  saving: boolean;
  fieldErrors: FieldErrors;
  onChange: (field: keyof FieldErrors) => void;
  config?: AccountFormConfig;
}) {
  const locked = !!config;
  const showBankFields = locked ? !!config!.showBankFields : true;
  const showAddressFields = !!config?.showAddressFields;
  const balanceLabel = config?.balanceLabel ?? "Current balance";
  const balanceHint = config
    ? config.balanceHint
    : "Use negative for credit/loan balances owed";
  // Seed the split address inputs from the single stored line so City/State/ZIP
  // land in their own boxes on edit instead of the whole address in the street
  // field (2026-06-26 report). Re-joined on save by coalesceAddressFields.
  const addr = showAddressFields ? parseStoredAddress(initial?.address ?? "") : null;
  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 p-4 bg-stone-50 dark:bg-ink-750 rounded-xl border border-stone-200 dark:border-white/5">
      <div className="sm:col-span-2">
        <Input
          id={`${formId}-name`}
          label="Account name *"
          name="name"
          type="text"
          defaultValue={initial?.name ?? ""}
          placeholder={showBankFields ? "Chase Checking" : "e.g. My 2021 Civic"}
          maxLength={100}
          form={formId}
          onChange={() => onChange("name")}
          aria-required="true"
          error={fieldErrors.name ?? undefined}
        />
      </div>

      {showBankFields && (
        <>
          <div>
            <Input
              id={`${formId}-institution`}
              label="Institution"
              name="institution_name"
              type="text"
              defaultValue={initial?.institution_name ?? ""}
              placeholder="Chase"
              maxLength={100}
              form={formId}
            />
          </div>
          <div>
            <Input
              id={`${formId}-mask`}
              label="Last 4 digits"
              name="mask"
              type="text"
              inputMode="numeric"
              pattern="\d{4}"
              maxLength={4}
              defaultValue={initial?.mask ?? ""}
              placeholder="4821"
              form={formId}
              onChange={() => onChange("mask")}
              hint="Optional, 4 digits only"
              error={fieldErrors.mask ?? undefined}
            />
          </div>
        </>
      )}

      {/* Type / subtype: full pickers in the generic (edit) form; hidden +
          optional compact choice in the locked add forms. */}
      {locked ? (
        <>
          <input type="hidden" name="type" value={config!.type} form={formId} />
          {config!.subtypeChoices && config!.subtypeChoices.length > 0 ? (
            <div className="sm:col-span-2">
              <Select
                id={`${formId}-subtype`}
                label="Kind"
                name="subtype"
                defaultValue={initial?.subtype ?? config!.subtypeChoices[0]!.value}
                form={formId}
              >
                {config!.subtypeChoices.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
              </Select>
            </div>
          ) : (
            <input type="hidden" name="subtype" value={initial?.subtype ?? config!.subtype ?? "other"} form={formId} />
          )}
        </>
      ) : (
        <>
          <div>
            <Select id={`${formId}-type`} label="Account type" name="type" defaultValue={initial?.type ?? "depository"} form={formId}>
              {TYPES.map(t => <option key={t} value={t}>{capitalize(t)}</option>)}
            </Select>
          </div>
          <div>
            <Select id={`${formId}-subtype`} label="Subtype" name="subtype" defaultValue={initial?.subtype ?? "checking"} form={formId}>
              {SUBTYPES.map(t => <option key={t} value={t}>{capitalize(t)}</option>)}
            </Select>
          </div>
        </>
      )}

      {/* Tax treatment (migration 0143) — orthogonal to type/subtype (a
          "money market" can be taxable or sit inside an IRA). Drives the
          net-worth tax buckets and the HSA vault ('hsa' identifies the
          account). '' submits as clear-to-untagged (resolveTaxTreatment). */}
      <div className="sm:col-span-2">
        <Select
          id={`${formId}-tax-treatment`}
          label="Tax treatment"
          name="tax_treatment"
          defaultValue={initial?.tax_treatment ?? ""}
          form={formId}
          hint="Used by net-worth tax buckets and the HSA vault."
        >
          <option value="">Not set</option>
          {TAX_TREATMENTS.map((t) => <option key={t} value={t}>{TAX_TREATMENT_LABELS[t]}</option>)}
        </Select>
      </div>

      <div className={showBankFields ? "" : "sm:col-span-2"}>
        <label htmlFor={`${formId}-current-balance`} className={labelCls}>
          {balanceLabel} <span className="text-rose-500" aria-hidden="true">*</span>
        </label>
        <div className="relative">
          <span className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400 text-sm" aria-hidden="true">$</span>
          <input
            id={`${formId}-current-balance`}
            name="current_balance"
            type="text"
            inputMode="decimal"
            defaultValue={initial?.current_balance_cents != null ? (initial.current_balance_cents / 100).toFixed(2) : ""}
            placeholder="0.00"
            form={formId}
            onChange={() => onChange("current_balance")}
            aria-required="true"
            aria-describedby={fieldErrors.current_balance ? `${formId}-balance-err` : (balanceHint ? `${formId}-balance-hint` : undefined)}
            aria-invalid={!!fieldErrors.current_balance}
            className={`${fieldErrors.current_balance ? inputErrCls : inputCls} pl-6`}
          />
        </div>
        {balanceHint && <p id={`${formId}-balance-hint`} className="text-xs text-gray-400 mt-1">{balanceHint}</p>}
        {fieldErrors.current_balance && <p id={`${formId}-balance-err`} className={errCls} role="alert">{fieldErrors.current_balance}</p>}
      </div>

      {showBankFields && (
        <div>
          <label htmlFor={`${formId}-available-balance`} className={labelCls}>Available balance</label>
          <div className="relative">
            <span className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400 text-sm" aria-hidden="true">$</span>
            <input
              id={`${formId}-available-balance`}
              name="available_balance"
              type="text"
              inputMode="decimal"
              defaultValue={initial?.available_balance_cents != null ? (initial.available_balance_cents / 100).toFixed(2) : ""}
              placeholder="Optional"
              form={formId}
              onChange={() => onChange("available_balance")}
              aria-describedby={fieldErrors.available_balance ? `${formId}-avail-err` : undefined}
              aria-invalid={!!fieldErrors.available_balance}
              className={`${fieldErrors.available_balance ? inputErrCls : inputCls} pl-6`}
            />
          </div>
          {fieldErrors.available_balance && <p id={`${formId}-avail-err`} className={errCls} role="alert">{fieldErrors.available_balance}</p>}
        </div>
      )}

      {/* Property address — same street + City/State/ZIP layout as the AVM
          "Track this home's value automatically" form (HomeValuePanel), so the
          two address surfaces match. The parts are recombined into the single
          stored `address` string in handleCreate/handleEdit (coalesceAddressFields).
          On edit we split the stored single-line address (parseStoredAddress)
          so City/State/ZIP seed their own fields instead of all landing in the
          street box. */}
      {showAddressFields && (
        <div className="sm:col-span-2 space-y-2">
          <Input
            id={`${formId}-address`}
            label="Property address"
            name="address_line1"
            type="text"
            autoComplete="address-line1"
            defaultValue={addr?.line1 ?? ""}
            placeholder="Street address"
            maxLength={200}
            form={formId}
            hint="Used for automatic valuation when you turn it on; safe to leave blank."
          />
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            <Input id={`${formId}-address-city`} label="City" name="address_city" type="text" autoComplete="address-level2" defaultValue={addr?.city ?? ""} placeholder="City" maxLength={100} form={formId} />
            <StateSelect id={`${formId}-address-state`} label="State" name="address_state" defaultValue={addr?.state ?? ""} form={formId} />
            <Input id={`${formId}-address-zip`} label="ZIP" name="address_zip" type="text" autoComplete="postal-code" inputMode="numeric" defaultValue={addr?.postalCode ?? ""} placeholder="78701" maxLength={20} form={formId} />
          </div>
        </div>
      )}

      <div className="sm:col-span-2 flex justify-end gap-2 pt-1">
        <button
          type="button"
          onClick={onCancel}
          className="px-4 py-2 text-sm text-gray-500 dark:text-ink-50/65 hover:text-brand-black dark:hover:text-ink-50 rounded-xl hover:bg-stone-100 dark:hover:bg-ink-700 transition-colors"
        >
          Cancel
        </button>
        <Button
          type="submit"
          form={formId}
          variant="primary"
          size="sm"
          loading={saving}
        >
          {saving ? "Saving…" : "Save account"}
        </Button>
      </div>
    </div>
  );
}

/** The "Add account ▾" menu items → locked-form config (or special flows). */
const ADD_KINDS: { kind: AddKind; emoji: string; label: string }[] = [
  { kind: "cash",       emoji: "💵", label: "Cash / Checking / Savings" },
  { kind: "credit",     emoji: "💳", label: "Credit card" },
  { kind: "loan",       emoji: "🏦", label: "Loan / Mortgage" },
  { kind: "investment", emoji: "📈", label: "Investment" },
  { kind: "home",       emoji: "🏠", label: "Home / property" },
  { kind: "vehicle",    emoji: "🚗", label: "Vehicle" },
  { kind: "other",      emoji: "📦", label: "Other asset" },
];

interface PlaidItem {
  id:               string;
  user_id:          string;       // ownership gate for the Disconnect button
  institution_name: string | null;
  status:           string;
  last_synced_at:   string | null;
  /** Plaid's transactions_update_status (migration 0142) — 'INITIAL_UPDATE_
   *  COMPLETE' while the historical backfill is still running behind the
   *  recent window that's already visible. Null for pre-migration rows/an
   *  item mid-first-incremental-page — never treated as "importing". */
  transactions_update_status: string | null;
}

/** True only for an explicit non-final status — null/'HISTORICAL_UPDATE_
 *  COMPLETE' both mean "nothing to report" here. */
function isImportingHistory(item: PlaidItem): boolean {
  return item.transactions_update_status === "INITIAL_UPDATE_COMPLETE";
}

export default function AccountsManager({
  accounts: initialAccounts,
  plaidItems = [],
  currentUserId,
  memberNames = {},
  homeValueEnabled = false,
  isPlus = true,
}: {
  accounts:      Account[];
  plaidItems?:   PlaidItem[];
  currentUserId: string;
  /** Map of user_id → display name for household members. The caller's
   *  own id can be omitted; missing entries fall back to "Family member". */
  memberNames?: Record<string, string>;
  /** When true, render the home-value (AVM) panel on manual property rows. */
  homeValueEnabled?: boolean;
  /** Compound Plus tier — AVM auto-valuation affordances show a paywall when
   *  false (manual property entry stays free). */
  isPlus?: boolean;
}) {
  const router = useRouter();
  // Read accounts straight from props so router.refresh() + Realtime updates
  // are picked up automatically. `useOptimistic` then lets the delete handler
  // hide a row instantly while the server roundtrip is in flight — React
  // discards the optimistic state on the next render with fresh props.
  const [accounts, removeAccountOptimistically] = useOptimistic(
    initialAccounts,
    (current: Account[], idToRemove: string) => current.filter((a) => a.id !== idToRemove),
  );
  // Unified "Add account ▾" menu. `addKind` is the selected kind (null = no
  // add form open); `addMenuOpen` toggles the dropdown. Replaces the old
  // separate Add-Manually / Add-Investment / Add-a-Home buttons.
  const [addMenuOpen, setAddMenuOpen] = useState(false);
  const [addKind, setAddKind] = useState<AddKind | null>(null);
  // For the investment kind: the picked tile pre-fills name + type=investment.
  // Until a tile is chosen (addInitial undefined) the tiles are shown.
  const [addInitial, setAddInitial] = useState<Partial<Account> | undefined>(undefined);

  // Open a kind from the menu. Investment shows tiles first (addInitial unset);
  // the other form-kinds open their locked form immediately.
  function openAddKind(kind: AddKind) {
    setAddMenuOpen(false);
    setEditId(null);
    setAddInitial(undefined);
    setAddKind(kind);
  }
  function closeAdd() {
    setAddKind(null);
    setAddInitial(undefined);
  }
  const [editId, setEditId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [disconnectingId, setDisconnectingId] = useState<string | null>(null);
  // After the user removes accounts via Plaid Account Select (manage mode),
  // these are the accounts that were detached to manual — the popup asks
  // whether to also delete their transactions. null = popup closed.
  const [removedAccounts, setRemovedAccounts] = useState<ManagedRemovedAccount[] | null>(null);
  // Trap only — no Escape close: the user must explicitly choose to keep or
  // delete the detached accounts' history.
  const removedTrapRef = useFocusTrap(Boolean(removedAccounts && removedAccounts.length > 0));
  const [purgingRemoved, setPurgingRemoved] = useState(false);
  // Institution (default) vs type-based grouping lens.
  const [groupBy, setGroupBy] = useState<GroupBy>("institution");
  // Inline rename — works for both Plaid and manual accounts. Full edit
  // (balance/type/etc.) stays manual-only via the existing editId path.
  const [renameId, setRenameId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [renaming, setRenaming] = useState(false);
  // Styled delete confirmation — replaces browser confirm().
  const [deleteConfirm, setDeleteConfirm] = useState<{ id: string; name: string } | null>(null);
  // Styled disconnect confirmation — replaces the raw window.confirm() below.
  const [disconnectConfirm, setDisconnectConfirm] = useState<{ itemId: string; institution: string } | null>(null);

  async function handleRename(id: string) {
    const trimmed = renameValue.trim();
    if (!trimmed) {
      toast.error("Name is required");
      return;
    }
    setRenaming(true);
    try {
      const result = await renameAccount(id, trimmed);
      if (result.error) {
        toast.error(result.error);
        return;
      }
      toast.success("Account renamed");
      setRenameId(null);
      router.refresh();
    } finally {
      setRenaming(false);
    }
  }
  const [serverError, setServerError] = useState("");
  const [addFieldErrors, setAddFieldErrors] = useState<FieldErrors>({ name: null, mask: null, current_balance: null, available_balance: null });
  const [editFieldErrors, setEditFieldErrors] = useState<FieldErrors>({ name: null, mask: null, current_balance: null, available_balance: null });

  function validateForm(fd: FormData): FieldErrors {
    return {
      name: validateRequired(fd.get("name") as string ?? "", "Account name"),
      mask: validateMask(fd.get("mask") as string ?? ""),
      current_balance: validateAmount(fd.get("current_balance") as string ?? "", "Current balance", { required: true, allowNegative: true }),
      available_balance: (fd.get("available_balance") as string ?? "").trim()
        ? validateAmount(fd.get("available_balance") as string, "Available balance", { required: false })
        : null,
    };
  }

  async function handleCreate(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    coalesceAddressFields(fd);
    const errors = validateForm(fd);
    setAddFieldErrors(errors);
    if (hasErrors(errors)) return;

    setSaving(true); setServerError("");
    let result: Awaited<ReturnType<typeof createAccount>>;
    try {
      result = await createAccount(Object.fromEntries(fd) as AccountInput);
    } catch (e) {
      logClientError("accounts.create_failed", e, { module: "accounts.manager" });
      setSaving(false);
      const msg = "Couldn't reach the server. Check your connection and try again.";
      setServerError(toastActionError(e, msg));
      return;
    }
    setSaving(false);
    if (result.error) { toast.error(result.error); setServerError(result.error); return; }
    toast.success("Account added");
    // Commit the form close + RSC refetch together. Without the transition,
    // React flushes setAddKind(null) immediately and router.refresh() runs
    // after — the page can render once with the stale prop in between.
    startTransition(() => {
      setAddKind(null);
      setAddInitial(undefined);
      router.refresh();
    });
  }

  async function handleEdit(e: React.FormEvent<HTMLFormElement>, id: string) {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    coalesceAddressFields(fd);
    const errors = validateForm(fd);
    setEditFieldErrors(errors);
    if (hasErrors(errors)) return;

    setSaving(true); setServerError("");
    let result: Awaited<ReturnType<typeof updateAccount>>;
    try {
      result = await updateAccount(id, Object.fromEntries(fd) as AccountInput);
    } catch (e) {
      logClientError("accounts.update_failed", e, { module: "accounts.manager" });
      setSaving(false);
      const msg = "Couldn't reach the server. Check your connection and try again.";
      setServerError(toastActionError(e, msg));
      return;
    }
    setSaving(false);
    if (result.error) { toast.error(result.error); setServerError(result.error); return; }
    toast.success("Account updated");
    startTransition(() => {
      setEditId(null);
      router.refresh();
    });
  }

  async function confirmDelete(id: string) {
    setDeleteConfirm(null);
    setDeletingId(id);
    // useOptimistic only applies its update INSIDE a transition — without
    // startTransition() the row never disappears. The transition body must
    // be async so the optimistic state persists until the server call
    // resolves. React snaps back to the latest prop afterward; on success
    // we router.refresh() so the parent ships an array without this row.
    startTransition(async () => {
      removeAccountOptimistically(id);
      try {
        const result = await deleteAccount(id);
        setDeletingId(null);
        if (result.error) {
          toast.error(result.error);
          setServerError(result.error);
          return;
        }
        toast.success("Account deleted");
        router.refresh();
      } catch (e) {
        logClientError("accounts.delete_failed", e, { module: "accounts.manager" });
        setDeletingId(null);
        toastActionError(e, "Couldn't delete the account. Check your connection and try again.");
        router.refresh();
      }
    });
  }

  async function confirmDisconnect() {
    if (!disconnectConfirm) return;
    const { itemId, institution } = disconnectConfirm;
    setDisconnectConfirm(null);
    setDisconnectingId(itemId);
    try {
      const res = await fetch(`/api/plaid/items/${itemId}/disconnect`, { method: "POST" });
      const json = await res.json() as { ok?: boolean; error?: string; note?: string; accounts?: ManagedRemovedAccount[] };
      if (!res.ok || !json.ok) {
        if (json.error) logClientError("accounts.disconnect_failed", new Error(json.error), { module: "accounts.manager" });
        toast.error("Could not disconnect");
        return;
      }
      toast.success(json.note ?? `${institution} disconnected.`);
      router.refresh();
      // Offer to also delete the transaction history for this bank's accounts.
      // Only worth prompting when there's actually history to remove.
      const withTxns = (json.accounts ?? []).filter((a) => a.transactionCount > 0);
      if (withTxns.length > 0) setRemovedAccounts(withTxns);
    } finally {
      setDisconnectingId(null);
    }
  }

  // Manage-mode (Account Select) returned a set of removed accounts — already
  // detached to manual server-side. Only surface the popup when something was
  // actually removed; otherwise the button just refreshed the connection.
  function handleManaged(removed: ManagedRemovedAccount[]) {
    if (removed.length > 0) setRemovedAccounts(removed);
  }

  // "Delete transactions" choice in the popup: delete each detached account
  // (which now also clears its ledger transactions). "Keep" simply dismisses —
  // the accounts already live on as frozen manual accounts.
  async function handlePurgeRemoved() {
    if (!removedAccounts) return;
    setPurgingRemoved(true);
    try {
      let failed = 0;
      for (const acct of removedAccounts) {
        const result = await deleteAccount(acct.id);
        if (result.error) { failed++; toast.error(`Couldn't remove ${acct.name}: ${result.error}`); }
      }
      if (failed === 0) {
        toast.success(
          removedAccounts.length === 1
            ? "Removed account and its transactions."
            : `Removed ${removedAccounts.length} accounts and their transactions.`,
        );
      }
      setRemovedAccounts(null);
      router.refresh();
    } catch (e) {
      logClientError("accounts.purge_removed_failed", e, { module: "accounts.manager" });
      toastActionError(e, "Couldn't delete the transactions. Check your connection and try again.");
    } finally {
      setPurgingRemoved(false);
    }
  }

  // ── Grouping ────────────────────────────────────────────────────────────
  let groupEntries: [string, Account[]][];
  if (groupBy === "institution") {
    const g: Record<string, Account[]> = {};
    for (const a of accounts) {
      const key = a.institution_name ?? "Manual Accounts";
      (g[key] ??= []).push(a);
    }
    groupEntries = Object.entries(g);
  } else {
    groupEntries = TYPE_GROUPS
      .map((tg) => [tg.label, accounts.filter((a) => tg.types.includes(a.type))] as [string, Account[]])
      .filter(([, accts]) => accts.length > 0);
  }

  // Plaid items keyed by institution name, for the merged group headers.
  const itemsByInstitution = new Map<string, PlaidItem[]>();
  for (const it of plaidItems) {
    const key = it.institution_name ?? "Unknown bank";
    const arr = itemsByInstitution.get(key) ?? [];
    arr.push(it);
    itemsByInstitution.set(key, arr);
  }

  const hasPlaidAccounts = accounts.some(a => !a.is_manual);
  const needsReauthItems = plaidItems.filter(it => it.status === "needs_reauth" && it.user_id === currentUserId);
  const formOpen = addKind !== null || editId !== null;

  // ── Add-account menu + active-form helpers ────────────────────────────────
  // Investment quick-add tiles (pre-fill name + type=investment so net worth
  // stays complete without paying Plaid's per-account Investments fee). Multiple
  // IRAs/HSAs/401(k)s get a numeric suffix so they're easy to tell apart.
  const INVESTMENT_TILES: { label: string; name: string; hint?: string }[] = [
    { label: "401(k)",    name: "401(k)" },
    { label: "IRA",       name: "IRA" },
    { label: "Roth IRA",  name: "Roth IRA" },
    { label: "Brokerage", name: "Brokerage" },
    { label: "HSA ✦",     name: "HSA", hint: "Triple-tax: pre-tax in, tax-free growth, tax-free medical withdrawals" },
  ];
  const investmentNames = accounts.filter((a) => a.type === "investment").map((a) => a.name.toLowerCase().trim());
  function suffixedName(base: string): string {
    const baseLower = base.toLowerCase().trim();
    if (!investmentNames.includes(baseLower)) return base;
    let n = 2;
    while (investmentNames.includes(`${baseLower} #${n}`)) n++;
    return `${base} #${n}`;
  }

  // Config for the currently-open locked form (null for the home / investment-
  // tile-picker states, which render their own UI).
  const activeConfig: AccountFormConfig | undefined =
    addKind === "investment" ? INVESTMENT_CONFIG
    : addKind && addKind !== "home" ? ADD_FORM_CONFIG[addKind]
    : undefined;
  const activeKindLabel = ADD_KINDS.find((k) => k.kind === addKind)?.label ?? "account";

  // Shared "Add account ▾" dropdown — rendered in both the empty state and the
  // action bar (mutually exclusive by account count, so one instance is live).
  const addMenu = (
    <div className="relative">
      <button
        type="button"
        onClick={() => setAddMenuOpen((o) => !o)}
        aria-expanded={addMenuOpen}
        aria-haspopup="menu"
        className="inline-flex items-center gap-1.5 px-4 py-2 border border-stone-200 dark:border-white/5 text-brand-black dark:text-ink-50 rounded-xl text-sm font-semibold hover:bg-stone-50 dark:hover:bg-ink-750 transition-colors"
      >
        <span className="text-lg leading-none" aria-hidden="true">+</span> Add account
        <span aria-hidden="true" className="text-[10px] opacity-70">▼</span>
      </button>
      {addMenuOpen && (
        <>
          {/* click-away backdrop */}
          <button type="button" aria-hidden="true" tabIndex={-1} onClick={() => setAddMenuOpen(false)} className="fixed inset-0 z-10 cursor-default" />
          <div role="menu" className="absolute left-0 z-20 mt-1 w-64 rounded-xl border border-stone-200 dark:border-white/8 bg-white dark:bg-ink-800 shadow-lg p-1">
            {ADD_KINDS.map((k) => (
              <button
                key={k.kind}
                type="button"
                role="menuitem"
                onClick={() => openAddKind(k.kind)}
                className="w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-sm text-brand-black dark:text-ink-50 hover:bg-stone-50 dark:hover:bg-ink-750 transition-colors text-left"
              >
                <span aria-hidden="true" className="text-base w-5 text-center">{k.emoji}</span>
                {k.label}
              </button>
            ))}
          </div>
        </>
      )}
    </div>
  );

  return (
    <div className="space-y-4">
      {serverError && (
        <Alert variant="danger">{serverError}</Alert>
      )}

      {/* Re-auth banner — promoted to the top so a broken connection is the
          first thing the user sees and can fix in one click. */}
      {needsReauthItems.length > 0 && !formOpen && (
        <Alert
          variant="warning"
          title={needsReauthItems.length === 1 ? "A bank needs to be reconnected" : `${needsReauthItems.length} banks need to be reconnected`}
        >
          <p className="mb-3">
            Your bank asked us to verify your login again. Until you reconnect, new transactions and balances won&apos;t sync.
          </p>
          <div className="flex flex-wrap gap-2">
            {needsReauthItems.map((it) => (
              <PlaidLinkButton
                key={it.id}
                mode="reauth"
                itemId={it.id}
                label={`Reconnect ${it.institution_name ?? "bank"} →`}
                className="inline-flex items-center gap-1.5 px-3 py-2 bg-amber-600 text-white rounded-xl text-xs font-semibold hover:bg-amber-700 transition-colors disabled:opacity-50"
              />
            ))}
          </div>
        </Alert>
      )}

      {/* Empty state */}
      {accounts.length === 0 && !formOpen && (
        <Card bordered>
          <EmptyState
            icon={<span className="w-14 h-14 rounded-2xl bg-brand-green/10 text-brand-green flex items-center justify-center text-2xl">🏦</span>}
            title="No accounts yet"
            description="Connect your bank in seconds with Plaid, or add an account manually."
            action={
              <div className="flex flex-col sm:flex-row gap-2 justify-center items-center">
                <PlaidLinkButton
                  label="Connect a Bank →"
                  className="inline-flex items-center justify-center gap-1.5 px-4 py-2 bg-brand-green dark:bg-pine-deep text-white rounded-xl text-sm font-semibold hover:bg-brand-green/90 transition-colors disabled:opacity-50"
                />
                {addMenu}
              </div>
            }
          />
        </Card>
      )}

      {/* ── Add action bar (TOP) ──────────────────────────────────────────
          A single "Add account ▾" menu of named kinds, each routing to a
          purpose-built form (no type/subtype dropdown maze). The primary
          "Connect a Bank" CTA moved to the PageHeader action slot
          (ConnectBankHeaderButton, 2026-07-10 UI audit) so it's persistent
          like Transactions/Analytics; the empty state below keeps its own
          copy. */}
      {accounts.length > 0 && !formOpen && (
        <Card bordered className="p-4">
          <div className="flex flex-wrap items-center gap-2">
            {addMenu}
          </div>
        </Card>
      )}

      {/* ── Active add form (one per selected kind) ─────────────────────── */}
      {/* Home — dedicated address-first AVM flow. */}
      {addKind === "home" && (
        <Card bordered className="p-4">
          <AddHomeForm homeValueEnabled={homeValueEnabled} isPlus={isPlus} onDone={closeAdd} />
        </Card>
      )}

      {/* Investment — pick the kind of account, then enter its balance. */}
      {addKind === "investment" && addInitial === undefined && (
        <Card bordered className="p-4">
          <p className="text-sm font-semibold text-brand-black dark:text-ink-50 mb-1">Add an investment account</p>
          <p className="text-xs text-gray-500 dark:text-ink-50/65 mb-3">
            Track a 401(k), IRA, brokerage, or HSA so net worth stays complete. Multiple IRAs / HSAs are supported — we&apos;ll suffix the name (#2, #3) so they&apos;re easy to tell apart.
          </p>
          <div className="flex flex-wrap gap-2">
            {INVESTMENT_TILES.map((tile) => (
              <button
                key={tile.label}
                type="button"
                onClick={() => setAddInitial({ type: "investment", subtype: "other", name: suffixedName(tile.name) } as Partial<Account>)}
                title={tile.hint}
                className="px-3 py-1.5 text-xs font-medium bg-white dark:bg-ink-800 border border-stone-200 dark:border-white/5 rounded-xl text-brand-black dark:text-ink-50 hover:border-brand-green hover:text-brand-green transition-colors"
              >
                + {tile.label}
              </button>
            ))}
          </div>
          <div className="mt-3">
            <button type="button" onClick={closeAdd} className="text-xs text-gray-500 dark:text-ink-50/65 hover:underline">Cancel</button>
          </div>
        </Card>
      )}

      {/* Locked generic form for every other kind (and investment after a tile
          is picked). type/subtype are hidden + preset by `activeConfig`. */}
      {addKind && activeConfig && !(addKind === "investment" && addInitial === undefined) && (
        <Card bordered className="p-4">
          <p className="text-sm font-semibold text-brand-black dark:text-ink-50 mb-3">
            Add {activeKindLabel.toLowerCase()}
          </p>
          <form id="add-acct-form" onSubmit={handleCreate} noValidate aria-label="Add new account" />
          <AccountForm
            id="add-acct-form"
            initial={addInitial}
            config={activeConfig}
            onCancel={() => {
              closeAdd();
              setAddFieldErrors({ name: null, mask: null, current_balance: null, available_balance: null });
            }}
            saving={saving}
            fieldErrors={addFieldErrors}
            onChange={field => setAddFieldErrors(f => ({ ...f, [field]: null }))}
          />
        </Card>
      )}

      {/* Grouping toggle */}
      {accounts.length > 0 && !formOpen && (
        <div className="flex items-center justify-end gap-2">
          <span className="text-xs text-gray-500 dark:text-ink-50/65">Group By</span>
          <SegmentedControl<GroupBy>
            label="Group accounts by"
            size="sm"
            options={[
              { value: "institution", label: "Bank" },
              { value: "type",        label: "Type" },
            ]}
            value={groupBy}
            onChange={setGroupBy}
          />
        </div>
      )}

      {/* Account groups */}
      {groupEntries.map(([groupKey, accts]) => {
        const groupBalance = accts.reduce((s, a) =>
          isLiabilityAccount(a.type) ? s - Math.abs(a.current_balance_cents) : s + a.current_balance_cents, 0);

        // Institution-mode header extras: sync status + disconnect, folded in
        // from the old standalone "Connected banks" panel.
        const groupItems = groupBy === "institution" ? (itemsByInstitution.get(groupKey) ?? []) : [];
        const ownedItems = groupItems.filter((it) => it.user_id === currentUserId);
        const groupNeedsReauth = groupItems.some((it) => it.status === "needs_reauth");
        const groupImporting = groupItems.some((it) => isImportingHistory(it));
        const lastSynced = groupItems
          .map((it) => it.last_synced_at)
          .filter((s): s is string => !!s)
          .sort()
          .pop() ?? null;
        const typeMeta = groupBy === "type" ? TYPE_GROUPS.find((t) => t.label === groupKey) : undefined;

        return (
          <Card key={groupKey} bordered className="overflow-hidden">
            <div className="flex items-center justify-between px-6 py-4 border-b border-stone-100 dark:border-white/8 gap-3">
              <div className="flex items-center gap-3 min-w-0">
                <div className="w-9 h-9 rounded-xl bg-brand-green/10 text-brand-green flex items-center justify-center font-bold text-sm shrink-0" aria-hidden="true">
                  {typeMeta ? typeMeta.emoji : groupKey.slice(0, 2).toUpperCase()}
                </div>
                <div className="min-w-0">
                  <p className="font-semibold text-brand-black dark:text-ink-50 truncate">
                    {groupKey}
                    {groupBy === "type" && <span className="ml-1.5 text-xs font-normal text-gray-400">({accts.length})</span>}
                  </p>
                  {groupBy === "institution" && groupItems.length > 0 && (
                    <p className="text-xs text-gray-500 dark:text-ink-50/65">
                      {groupNeedsReauth ? (
                        <span className="text-amber-600 font-medium">Needs re-auth</span>
                      ) : groupImporting ? (
                        <span className="text-blue-500 font-medium">Importing transaction history…</span>
                      ) : lastSynced ? (
                        <ClientTimestamp iso={lastSynced} mode="relative" prefix="Synced" />
                      ) : (
                        "Sync pending…"
                      )}
                    </p>
                  )}
                </div>
              </div>
              <div className="flex items-center gap-3 shrink-0">
                <p className={`text-sm font-semibold tabular-nums ${groupBalance >= 0 ? "text-brand-black dark:text-ink-50" : "text-rose-600"}`}>
                  {fmt(Math.abs(groupBalance))}
                </p>
                {/* Manage + Disconnect live in the institution header (Plaid
                    items the caller owns). "Manage accounts" opens Plaid's
                    Account Select so the user can remove a single account
                    without dropping the whole bank. Switch to "Bank" grouping
                    to see these. */}
                {ownedItems.map((it) => (
                  <span key={it.id} className="flex items-center gap-2">
                    {it.status !== "needs_reauth" && (
                      <PlaidLinkButton
                        mode="manage"
                        itemId={it.id}
                        label="Manage Accounts"
                        onManaged={handleManaged}
                        className="px-2.5 py-1 text-xs font-semibold text-brand-green border border-brand-green/30 rounded-lg hover:bg-brand-green/5 disabled:opacity-50 transition-colors"
                      />
                    )}
                    <button
                      onClick={() => setDisconnectConfirm({ itemId: it.id, institution: it.institution_name ?? "this bank" })}
                      disabled={disconnectingId === it.id}
                      className="px-2.5 py-1 text-xs font-semibold text-rose-600 dark:text-rose-400 border border-rose-200 dark:border-rose-900/40 rounded-lg hover:bg-rose-50 dark:hover:bg-rose-950/30 disabled:opacity-50 transition-colors"
                    >
                      {disconnectingId === it.id ? "Disconnecting…" : "Disconnect"}
                    </button>
                  </span>
                ))}
              </div>
            </div>

            {/* Credit-card utilization coaching — only in the Type lens, once
                per group, where it reads as a tip rather than per-row noise. */}
            {groupBy === "type" && groupKey === "Credit Cards" && (
              <p className="px-6 py-2 text-xs text-gray-500 dark:text-ink-50/65 bg-stone-50/60 dark:bg-ink-750/40 border-b border-stone-100 dark:border-white/8">
                💡 Tip: keeping each card under <strong>30%</strong> of its limit helps your credit score.
              </p>
            )}

            <div className="divide-y divide-stone-50 dark:divide-white/8">
              {accts.map(a => (
                <div key={a.id}>
                  {editId === a.id ? (
                    <div className="p-4">
                      <form
                        id={`edit-acct-${a.id}`}
                        onSubmit={e => handleEdit(e, a.id)}
                        noValidate
                        aria-label={`Edit ${a.name}`}
                      />
                      <AccountForm
                        id={`edit-acct-${a.id}`}
                        initial={a}
                        config={editConfigForAccount(a)}
                        onCancel={() => { setEditId(null); setEditFieldErrors({ name: null, mask: null, current_balance: null, available_balance: null }); }}
                        saving={saving}
                        fieldErrors={editFieldErrors}
                        onChange={field => setEditFieldErrors(f => ({ ...f, [field]: null }))}
                      />
                    </div>
                  ) : (
                    <div className="flex items-center gap-4 px-6 py-4 hover:bg-stone-50 dark:hover:bg-ink-750 transition-colors group">
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-2">
                          {renameId === a.id ? (
                            <form
                              onSubmit={(e) => { e.preventDefault(); void handleRename(a.id); }}
                              className="flex items-center gap-2 flex-1"
                            >
                              <input
                                type="text"
                                value={renameValue}
                                onChange={(e) => setRenameValue(e.target.value)}
                                onKeyDown={(e) => {
                                  if (e.key === "Escape") { setRenameId(null); }
                                }}
                                maxLength={100}
                                autoFocus
                                disabled={renaming}
                                className="text-sm font-medium px-2 py-1 border border-stone-200 dark:border-white/5 rounded-md bg-white dark:bg-ink-750 text-brand-black dark:text-ink-50 focus:outline-none focus:ring-2 focus:ring-brand-green flex-1 min-w-0"
                                aria-label={`Rename ${a.name}`}
                              />
                              <button
                                type="submit"
                                disabled={renaming}
                                className="text-xs font-semibold text-brand-green hover:text-brand-gold px-2 py-1 rounded disabled:opacity-50"
                              >
                                {renaming ? "…" : "Save"}
                              </button>
                              <button
                                type="button"
                                onClick={() => setRenameId(null)}
                                disabled={renaming}
                                className="text-xs font-semibold text-gray-400 hover:text-gray-600 px-2 py-1 rounded disabled:opacity-50"
                              >
                                Cancel
                              </button>
                            </form>
                          ) : (
                            <>
                              <p className="text-sm font-medium text-brand-black dark:text-ink-50">{a.name}</p>
                              {a.user_id === currentUserId && (
                                <button
                                  onClick={() => { setRenameId(a.id); setRenameValue(a.name); }}
                                  disabled={deletingId === a.id}
                                  className="min-w-[44px] min-h-[44px] inline-flex items-center justify-center text-gray-500 dark:text-ink-50/65 hover:text-brand-green rounded opacity-0 group-hover:opacity-100 focus:opacity-100 group-focus-within:opacity-100 [@media(hover:none)]:opacity-100 transition-opacity disabled:opacity-30"
                                  aria-label={`Rename ${a.name}`}
                                  title="Rename"
                                >
                                  <EditIcon />
                                </button>
                              )}
                            </>
                          )}
                          {renameId !== a.id && a.mask && <p className="text-xs text-gray-500 dark:text-ink-50/65">····{a.mask}</p>}
                          {a.name.toLowerCase().includes("hsa") && (
                            <span
                              className="text-xs bg-emerald-50 dark:bg-emerald-950/30 text-emerald-700 dark:text-emerald-400 font-medium px-1.5 py-0.5 rounded"
                              title="Triple tax advantage: contributions pre-tax, growth tax-free, withdrawals tax-free for medical. A Bogleheads favourite — max it before taxable brokerage."
                            >
                              ✦ Triple-tax
                            </span>
                          )}
                          {/* Plaid badge only in the Type lens — in the Bank
                              lens the whole group is the connected bank, so a
                              per-row badge is redundant. */}
                          {groupBy === "type" && !a.is_manual && <span className="text-xs bg-blue-50 dark:bg-blue-950/40 text-blue-600 dark:text-blue-300 font-medium px-1.5 py-0.5 rounded">Plaid</span>}
                          {a.user_id !== currentUserId && (
                            <span
                              className="text-xs bg-stone-100 dark:bg-ink-750 text-gray-600 dark:text-ink-50/80 font-medium px-1.5 py-0.5 rounded"
                              title="Shared from another household member — read-only for you"
                            >
                              {memberNames[a.user_id] ?? "Family member"}
                            </span>
                          )}
                        </div>
                        <span className={`inline-block text-xs font-medium px-2 py-0.5 rounded-full mt-1 capitalize ${SUBTYPE_COLOR[a.subtype] ?? "bg-stone-100 dark:bg-ink-750 text-gray-600 dark:text-ink-50/80"}`}>
                          {a.subtype}
                        </span>
                      </div>
                      {a.sparkline && a.sparkline.length > 1 && (() => {
                        const first = a.sparkline[0] ?? 0;
                        const last  = a.sparkline[a.sparkline.length - 1] ?? 0;
                        const trendUp = last >= first;
                        // For credit/loan, higher balance owed = worse, so flip the color.
                        const isLiability = isLiabilityAccount(a.type);
                        const positiveTrend = isLiability ? !trendUp : trendUp;
                        const deltaCents = last - first;
                        const direction  = trendUp ? "up" : "down";
                        const directionLabel = isLiability
                          ? (trendUp ? "balance owed up" : "balance owed down")
                          : (trendUp ? "balance up" : "balance down");
                        // Native title gives a quick "what is this?" hover
                        // explanation without a click. Spelled out in plain
                        // English so a first-time user immediately gets it.
                        const tooltip = `30-day balance trend — ${directionLabel} ${fmt(Math.abs(deltaCents))} over the last 30 days. Reconstructed from this account's transactions.`;
                        return (
                          <div
                            className="hidden sm:block shrink-0 text-gray-400 cursor-help"
                            role="img"
                            aria-label={`30-day balance trend for ${a.name}: ${directionLabel} ${fmt(Math.abs(deltaCents))}`}
                            title={tooltip}
                          >
                            <Sparkline
                              values={a.sparkline}
                              width={72}
                              height={22}
                              stroke={positiveTrend ? brand.pine : brand.danger}
                              fill={positiveTrend ? brand.pine : brand.danger}
                              ariaLabel={`30-day balance trend — ${direction} ${fmt(Math.abs(deltaCents))}`}
                            />
                          </div>
                        );
                      })()}
                      <div className="text-right shrink-0">
                        <p className={`text-sm font-semibold tabular-nums ${a.current_balance_cents < 0 ? "text-rose-600" : "text-brand-black dark:text-ink-50"}`}>
                          {a.current_balance_cents < 0 ? "-" : ""}{fmt(Math.abs(a.current_balance_cents))}
                        </p>
                        {a.available_balance_cents != null && a.available_balance_cents !== a.current_balance_cents && (
                          <p
                            className="text-xs text-gray-500 dark:text-ink-50/65 mt-0.5 tabular-nums cursor-help"
                            title="Available reflects pending transactions and holds. Current is your full balance."
                          >
                            {fmt(a.available_balance_cents)} available
                          </p>
                        )}
                        {/* Per-row sync stamp only in the Type lens — in the
                            Bank lens the group header already shows it. */}
                        {groupBy === "type" && a.last_synced_at && (
                          <p className="text-[10px] text-gray-500 dark:text-ink-50/65 mt-0.5">
                            <ClientTimestamp iso={a.last_synced_at} mode="relative" prefix="Synced" />
                          </p>
                        )}
                      </div>
                      {/* Full Edit + Delete only on MANUAL accounts owned by
                          the caller — editing balance/type/subtype on a Plaid
                          row would just get overwritten by the next sync. */}
                      {a.is_manual && a.user_id === currentUserId && renameId !== a.id && (
                        <div className="flex gap-1 opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity shrink-0">
                          <button
                            onClick={() => { setEditId(a.id); setEditFieldErrors({ name: null, mask: null, current_balance: null, available_balance: null }); }}
                            disabled={deletingId === a.id}
                            className="p-2 text-gray-500 dark:text-ink-50/65 hover:text-brand-green rounded-lg hover:bg-stone-100 dark:hover:bg-ink-750 transition-colors disabled:opacity-30 min-w-[44px] min-h-[44px] flex items-center justify-center"
                            aria-label={`Edit ${a.name}`}
                          >
                            <EditIcon />
                          </button>
                          <button
                            onClick={() => setDeleteConfirm({ id: a.id, name: a.name })}
                            disabled={deletingId === a.id}
                            className="p-2 text-gray-500 dark:text-ink-50/65 hover:text-rose-500 rounded-lg hover:bg-rose-50 dark:hover:bg-rose-950/30 transition-colors disabled:opacity-30 min-w-[44px] min-h-[44px] flex items-center justify-center"
                            aria-label={`Delete ${a.name}`}
                          >
                            {deletingId === a.id
                              ? <span className="w-4 h-4 border-2 border-rose-300 border-t-rose-500 rounded-full animate-spin inline-block" aria-hidden="true" />
                              : <TrashIcon />}
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                  {/* Home-value (AVM) controls — manual property accounts the
                      caller owns, when the integration is enabled. */}
                  {homeValueEnabled
                    && a.type === "other" && a.subtype === "property"
                    && a.is_manual && a.user_id === currentUserId
                    && editId !== a.id && (
                      <HomeValuePanel accountId={a.id} homeValue={a.homeValue ?? null} currentAddress={a.address ?? null} isPlus={isPlus} />
                    )}
                </div>
              ))}
            </div>
          </Card>
        );
      })}

      {/* In the Type lens, disconnect lives in the Bank lens — point users there. */}
      {groupBy === "type" && hasPlaidAccounts && !formOpen && (
        <p className="text-xs text-gray-400 text-center">
          Switch to <strong>Bank</strong> grouping to manage or disconnect connected banks.
        </p>
      )}

      {/* Plaid trust info — collapsed by default so it isn't permanent noise. */}
      {hasPlaidAccounts && !formOpen && <PlaidInfoCard />}

      {/* Removed-account transactions prompt — shown after Account Select
          detaches one or more accounts. They're already frozen as manual
          accounts; the user decides whether to also wipe their history. */}
      {removedAccounts && removedAccounts.length > 0 && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="removed-accts-title"
        >
          <div ref={removedTrapRef} className="bg-white dark:bg-ink-800 rounded-2xl shadow-xl border border-stone-200 dark:border-white/8 max-w-md w-full p-6">
            <p id="removed-accts-title" className="text-base font-semibold text-brand-black dark:text-ink-50 mb-1">
              Delete transaction history?
            </p>
            <p className="text-sm text-gray-500 dark:text-ink-50/65 mb-4">
              {removedAccounts.length === 1 ? "This account is" : `These ${removedAccounts.length} accounts are`} no
              longer syncing. Do you also want to delete {removedAccounts.length === 1 ? "its" : "their"} transaction
              history? If you keep it, the history stays and you can delete it anytime.
            </p>
            <ul className="space-y-1.5 mb-5 max-h-48 overflow-y-auto">
              {removedAccounts.map((a) => (
                <li key={a.id} className="flex items-center justify-between text-sm bg-stone-50 dark:bg-ink-750 rounded-lg px-3 py-2">
                  <span className="font-medium text-brand-black dark:text-ink-50 truncate">
                    {a.name}{a.mask ? ` ····${a.mask}` : ""}
                  </span>
                  <span className="text-xs text-gray-500 dark:text-ink-50/65 shrink-0 ml-2">
                    {a.transactionCount} transaction{a.transactionCount === 1 ? "" : "s"}
                  </span>
                </li>
              ))}
            </ul>
            <div className="flex justify-end gap-2">
              <Button
                type="button"
                variant="neutral"
                size="sm"
                onClick={() => { setRemovedAccounts(null); toast.success("Kept transaction history."); router.refresh(); }}
                disabled={purgingRemoved}
              >
                Keep transactions
              </Button>
              <Button
                type="button"
                variant="destructive"
                size="sm"
                onClick={handlePurgeRemoved}
                disabled={purgingRemoved}
              >
                {purgingRemoved ? "Deleting…" : "Delete transactions"}
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Account delete confirmation dialog */}
      <ConfirmDialog
        open={deleteConfirm !== null}
        onClose={() => setDeleteConfirm(null)}
        onConfirm={() => deleteConfirm && confirmDelete(deleteConfirm.id)}
        title={`Delete "${deleteConfirm?.name}"?`}
        confirmLabel="Delete account"
        loading={deletingId !== null && deletingId === deleteConfirm?.id}
      >
        This will permanently delete the account and all its linked transactions.
        Plaid-synced transactions for this account will also be removed.
        This cannot be undone.
      </ConfirmDialog>

      {/* Bank disconnect confirmation dialog — replaces window.confirm(). */}
      <ConfirmDialog
        open={disconnectConfirm !== null}
        onClose={() => setDisconnectConfirm(null)}
        onConfirm={confirmDisconnect}
        title={`Disconnect ${disconnectConfirm?.institution ?? "this bank"}?`}
        confirmLabel="Disconnect"
        loading={disconnectingId !== null && disconnectingId === disconnectConfirm?.itemId}
      >
        New transactions and balances will stop syncing.
      </ConfirmDialog>
    </div>
  );
}

function PlaidInfoCard() {
  return (
    <details className="group bg-blue-50 dark:bg-blue-950/20 border border-blue-200 dark:border-blue-800/40 rounded-2xl px-5 py-4">
      <summary className="flex items-center gap-2 cursor-pointer list-none text-sm font-semibold text-blue-800 dark:text-blue-300">
        <svg className="w-4 h-4 text-blue-600 dark:text-blue-400 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z" />
        </svg>
        How your bank data is protected (Plaid)
        <svg className="w-4 h-4 ml-auto text-blue-500 transition-transform group-open:rotate-180" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
        </svg>
      </summary>
      <div className="mt-3">
        <p className="text-xs text-blue-700 dark:text-blue-400 leading-relaxed">
          <strong>Plaid</strong> is a secure financial data service trusted by thousands of
          apps — including Venmo, Acorns, and Robinhood. It connects your bank to this
          portal so your balances and transactions stay up to date automatically.
        </p>
        <div className="mt-3 space-y-1.5 text-xs text-blue-700 dark:text-blue-400">
          <div className="flex items-start gap-2">
            <span className="text-blue-500 mt-0.5 shrink-0" aria-hidden="true">✓</span>
            <span>Your bank login credentials are entered directly on Plaid&apos;s secure site — never seen or stored by Make It Compound.</span>
          </div>
          <div className="flex items-start gap-2">
            <span className="text-blue-500 mt-0.5 shrink-0" aria-hidden="true">✓</span>
            <span>We only receive account names, last-4 digits, balances, and transactions — never full account numbers.</span>
          </div>
          <div className="flex items-start gap-2">
            <span className="text-blue-500 mt-0.5 shrink-0" aria-hidden="true">✓</span>
            <span>You can disconnect any account at any time — only you can do this, here in your portal or by managing connections at{" "}
              <a href="https://my.plaid.com" target="_blank" rel="noopener noreferrer" className="underline hover:text-blue-600 dark:hover:text-blue-300">my.plaid.com</a>.
            </span>
          </div>
        </div>
        <p className="mt-3 text-xs text-blue-600 dark:text-blue-500">
          <a href="/privacy#plaid-and-bank-connections" target="_blank" rel="noopener noreferrer" className="underline hover:text-blue-800 dark:hover:text-blue-300">
            Read our full data privacy policy →
          </a>
        </p>
      </div>
    </details>
  );
}

function EditIcon() {
  return (
    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z" />
    </svg>
  );
}
function TrashIcon() {
  return (
    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
    </svg>
  );
}
