"use client";

import { startTransition, useOptimistic, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import {
  createGoal, updateGoal, deleteGoal,
  createDebt, updateDebt, deleteDebt,
  type GoalInput, type DebtInput,
} from "@/app/(app)/actions";
import { validateRequired, validateAmount, validateApr, hasErrors } from "@/lib/form-validation";
import { logClientError } from "@/lib/log-client";
import { resolveGoalCurrentCents } from "@/lib/goals";
import { resolveDebtBalanceCents } from "@/lib/debts";
import LedgerHistory from "@/components/app/LedgerHistory";
import AutoLinkPanel from "@/components/app/AutoLinkPanel";
import type { TransactionLink } from "@/lib/transaction-links";

function celebrate(name: string) {
  // Lightweight CSS particle burst — no library needed.
  const colors = ["#085041", "#EF9F27", "#ffffff", "#34a853"];
  const count = 28;
  for (let i = 0; i < count; i++) {
    const el = document.createElement("span");
    const angle = Math.random() * 360;
    const dist  = 80 + Math.random() * 160;
    const size  = 6 + Math.random() * 8;
    Object.assign(el.style, {
      position: "fixed",
      left: "50%", top: "60%",
      width: `${size}px`, height: `${size}px`,
      borderRadius: Math.random() > 0.5 ? "50%" : "2px",
      background: colors[Math.floor(Math.random() * colors.length)],
      pointerEvents: "none",
      zIndex: "9999",
      transform: "translate(-50%,-50%)",
      animation: `mic-confetti 0.9s ease-out forwards`,
    });
    el.style.setProperty("--tx", `${Math.cos((angle * Math.PI) / 180) * dist}px`);
    el.style.setProperty("--ty", `${Math.sin((angle * Math.PI) / 180) * dist}px`);
    document.body.appendChild(el);
    setTimeout(() => el.remove(), 950);
  }

  // Inject keyframes once
  if (!document.getElementById("mic-confetti-style")) {
    const s = document.createElement("style");
    s.id = "mic-confetti-style";
    s.textContent = `@keyframes mic-confetti{0%{opacity:1;transform:translate(-50%,-50%)}100%{opacity:0;transform:translate(calc(-50% + var(--tx)),calc(-50% + var(--ty)))}}`;
    document.head.appendChild(s);
  }

  toast.success(`🎉 ${name} — complete!`, { description: "Amazing work reaching your goal!" });
}

type Goal = {
  id: string; user_id?: string; name: string; type: string;
  target_amount_cents: number; current_amount_cents: number;
  target_date: string | null; status: string;
  account_id: string | null;
  starting_balance_cents: number | null;
  account_balance_cents: number | null;
  accounts: { name: string } | null;
};

type Debt = {
  id: string; user_id?: string; name: string; type: string;
  balance_cents: number; original_balance_cents: number;
  apr_basis_points: number; min_payment_cents: number;
  payoff_strategy: string;
  treatment: string | null;
  account_id: string | null;
  account_balance_cents: number | null;
  accounts: { name: string } | null;
};

type Account = { id: string; name: string; mask: string | null; current_balance_cents: number | null };

type GoalFieldErrors = {
  name: string | null;
  target_amount: string | null;
  current_amount: string | null;
  target_date: string | null;
};

type DebtFieldErrors = {
  name: string | null;
  balance: string | null;
  original_balance: string | null;
  apr: string | null;
  min_payment: string | null;
};

const BLANK_GOAL_ERRORS: GoalFieldErrors = { name: null, target_amount: null, current_amount: null, target_date: null };
const BLANK_DEBT_ERRORS: DebtFieldErrors = { name: null, balance: null, original_balance: null, apr: null, min_payment: null };

const GOAL_TYPES = ["savings", "emergency_fund", "sinking_fund", "debt_payoff"];
const DEBT_TYPES = ["credit_card", "student_loan", "auto", "mortgage", "personal", "medical", "other"];
const GOAL_TYPE_LABEL: Record<string, string> = { savings: "Savings Goal", emergency_fund: "Emergency Fund", sinking_fund: "Sinking Fund", debt_payoff: "Debt Payoff" };
const GOAL_TYPE_COLOR: Record<string, string> = { savings: "bg-blue-50 text-blue-700", emergency_fund: "bg-brand-green/10 text-brand-green", sinking_fund: "bg-amber-50 text-amber-700", debt_payoff: "bg-rose-50 text-rose-700" };

function fmt(cents: number) {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(cents / 100);
}
function pct(current: number, target: number) {
  return target > 0 ? Math.min(Math.round((current / target) * 100), 100) : 0;
}
function monthsUntil(iso: string) {
  const t = new Date(iso + "T12:00:00"), n = new Date();
  return Math.max(0, (t.getFullYear() - n.getFullYear()) * 12 + (t.getMonth() - n.getMonth()));
}

const inputCls = "w-full px-3 py-2 border border-stone-200 dark:border-gray-600 rounded-xl text-sm text-brand-black dark:text-white placeholder:text-gray-400 dark:placeholder:text-gray-500 focus:outline-none focus:ring-2 focus:ring-brand-green bg-white dark:bg-gray-800";
const inputErrCls = "w-full px-3 py-2 border border-rose-400 rounded-xl text-sm text-brand-black dark:text-white placeholder:text-gray-400 dark:placeholder:text-gray-500 focus:outline-none focus:ring-2 focus:ring-rose-400 bg-white dark:bg-gray-800";
const labelCls = "block text-xs font-semibold text-gray-500 dark:text-gray-400 mb-1";
const errCls = "text-xs text-rose-600 mt-1";

function calcPayoff(balanceCents: number, aprBp: number, minPaymentCents: number) {
  if (balanceCents <= 0 || minPaymentCents <= 0) return null;
  const monthlyRate = aprBp > 0 ? (aprBp / 100 / 100) / 12 : 0;
  let balance = balanceCents;
  let months = 0;
  let totalInterest = 0;
  while (balance > 0 && months < 600) {
    const interest = Math.round(balance * monthlyRate);
    const payment  = Math.min(minPaymentCents, balance + interest);
    totalInterest += interest;
    balance = balance + interest - payment;
    months++;
  }
  if (months >= 600) return null;
  return { months, totalInterestCents: totalInterest };
}

function GoalFormCard({
  formId, initial, accounts, onCancel, saving, fieldErrors, onFieldChange,
}: {
  formId: string;
  initial?: Partial<Goal>;
  accounts: Account[];
  onSave: (data: GoalInput) => Promise<void>;
  onCancel: () => void;
  saving: boolean;
  fieldErrors: GoalFieldErrors;
  onFieldChange: (field: keyof GoalFieldErrors) => void;
}) {
  return (
    <div className="bg-stone-50 dark:bg-gray-800 border border-stone-200 dark:border-gray-700 rounded-2xl p-5 space-y-4">
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <div className="sm:col-span-2">
          <label htmlFor={`${formId}-name`} className={labelCls}>
            Goal name <span className="text-rose-500" aria-hidden="true">*</span>
          </label>
          <input
            id={`${formId}-name`}
            name="name"
            form={formId}
            type="text"
            defaultValue={initial?.name ?? ""}
            placeholder="Emergency Fund"
            maxLength={100}
            aria-required="true"
            aria-describedby={fieldErrors.name ? `${formId}-name-err` : undefined}
            aria-invalid={!!fieldErrors.name}
            onChange={() => onFieldChange("name")}
            className={fieldErrors.name ? inputErrCls : inputCls}
          />
          {fieldErrors.name && <p id={`${formId}-name-err`} className={errCls} role="alert">{fieldErrors.name}</p>}
        </div>
        <div>
          <label htmlFor={`${formId}-type`} className={labelCls}>Type</label>
          <select id={`${formId}-type`} name="type" form={formId} defaultValue={initial?.type ?? "savings"} className={inputCls}>
            {GOAL_TYPES.map(t => <option key={t} value={t}>{GOAL_TYPE_LABEL[t] ?? t}</option>)}
          </select>
        </div>
        <div>
          <label htmlFor={`${formId}-account`} className={labelCls}>Linked account (optional)</label>
          <select
            id={`${formId}-account`}
            name="account_id"
            form={formId}
            defaultValue={initial?.account_id ?? ""}
            className={inputCls}
            onChange={(e) => {
              // Auto-fill "Current amount saved" with the account's current
              // balance the moment a user links the goal to an account. The
              // form is uncontrolled, so write the value imperatively.
              const acct = accounts.find((a) => a.id === e.target.value);
              const input = document.getElementById(`${formId}-current`) as HTMLInputElement | null;
              if (!input) return;
              if (acct && acct.current_balance_cents != null) {
                input.value = (Math.max(0, acct.current_balance_cents) / 100).toFixed(2);
                onFieldChange("current_amount");
              }
            }}
          >
            <option value="">None</option>
            {accounts.map(a => <option key={a.id} value={a.id}>{a.name}{a.mask ? ` ····${a.mask}` : ""}</option>)}
          </select>
        </div>
        <div>
          <label htmlFor={`${formId}-target`} className={labelCls}>
            Target amount <span className="text-rose-500" aria-hidden="true">*</span>
          </label>
          <div className="relative">
            <span className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400 text-sm" aria-hidden="true">$</span>
            <input
              id={`${formId}-target`}
              name="target_amount"
              form={formId}
              type="number"
              min="0.01"
              max="999999999"
              step="0.01"
              defaultValue={initial?.target_amount_cents != null ? (initial.target_amount_cents / 100).toFixed(2) : ""}
              placeholder="10000.00"
              aria-required="true"
              aria-describedby={fieldErrors.target_amount ? `${formId}-target-err` : undefined}
              aria-invalid={!!fieldErrors.target_amount}
              onChange={() => onFieldChange("target_amount")}
              className={`${fieldErrors.target_amount ? inputErrCls : inputCls} pl-7`}
            />
          </div>
          {fieldErrors.target_amount && <p id={`${formId}-target-err`} className={errCls} role="alert">{fieldErrors.target_amount}</p>}
        </div>
        <div>
          <label htmlFor={`${formId}-current`} className={labelCls}>Current amount saved</label>
          <div className="relative">
            <span className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400 text-sm" aria-hidden="true">$</span>
            <input
              id={`${formId}-current`}
              name="current_amount"
              form={formId}
              type="number"
              min="0"
              max="999999999"
              step="0.01"
              defaultValue={initial?.current_amount_cents != null ? (initial.current_amount_cents / 100).toFixed(2) : "0"}
              placeholder="0.00"
              aria-describedby={fieldErrors.current_amount ? `${formId}-current-err` : undefined}
              aria-invalid={!!fieldErrors.current_amount}
              onChange={() => onFieldChange("current_amount")}
              className={`${fieldErrors.current_amount ? inputErrCls : inputCls} pl-7`}
            />
          </div>
          {fieldErrors.current_amount && <p id={`${formId}-current-err`} className={errCls} role="alert">{fieldErrors.current_amount}</p>}
        </div>
        <div className="col-span-2">
          <label htmlFor={`${formId}-date`} className={labelCls}>Target date (optional)</label>
          <input
            id={`${formId}-date`}
            name="target_date"
            form={formId}
            type="month"
            defaultValue={initial?.target_date ? initial.target_date.slice(0, 7) : ""}
            aria-describedby={fieldErrors.target_date ? `${formId}-date-err` : `${formId}-date-hint`}
            aria-invalid={!!fieldErrors.target_date}
            onChange={() => onFieldChange("target_date")}
            className={fieldErrors.target_date ? inputErrCls : inputCls}
          />
          <p id={`${formId}-date-hint`} className="text-xs text-gray-400 mt-1">Leave blank for no target date</p>
          {fieldErrors.target_date && <p id={`${formId}-date-err`} className={errCls} role="alert">{fieldErrors.target_date}</p>}
        </div>
      </div>
      <div className="flex justify-end gap-2 pt-1">
        <button type="button" onClick={onCancel} className="px-4 py-2 text-sm text-gray-500 dark:text-gray-400 hover:text-brand-black dark:hover:text-white rounded-xl hover:bg-stone-100 dark:hover:bg-gray-700 transition-colors">Cancel</button>
        <button
          type="submit"
          form={formId}
          disabled={saving}
          aria-disabled={saving}
          className="px-5 py-2 text-sm font-semibold bg-brand-green text-white rounded-xl hover:bg-emerald-800 transition-colors disabled:opacity-50"
        >
          {saving ? "Saving…" : "Save goal"}
        </button>
      </div>
    </div>
  );
}

function DebtFormCard({
  formId, initial, accounts, onCancel, saving, fieldErrors, onFieldChange,
}: {
  formId: string;
  initial?: Partial<Debt>;
  accounts: Account[];
  onSave: (data: DebtInput) => Promise<void>;
  onCancel: () => void;
  saving: boolean;
  fieldErrors: DebtFieldErrors;
  onFieldChange: (field: keyof DebtFieldErrors) => void;
}) {
  return (
    <div className="bg-stone-50 dark:bg-gray-800 border border-stone-200 dark:border-gray-700 rounded-2xl p-5 space-y-4">
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <div className="sm:col-span-2">
          <label htmlFor={`${formId}-name`} className={labelCls}>
            Debt name <span className="text-rose-500" aria-hidden="true">*</span>
          </label>
          <input
            id={`${formId}-name`}
            name="name"
            form={formId}
            type="text"
            defaultValue={initial?.name ?? ""}
            placeholder="Chase Freedom Visa"
            maxLength={100}
            aria-required="true"
            aria-describedby={fieldErrors.name ? `${formId}-name-err` : undefined}
            aria-invalid={!!fieldErrors.name}
            onChange={() => onFieldChange("name")}
            className={fieldErrors.name ? inputErrCls : inputCls}
          />
          {fieldErrors.name && <p id={`${formId}-name-err`} className={errCls} role="alert">{fieldErrors.name}</p>}
        </div>
        <div>
          <label htmlFor={`${formId}-type`} className={labelCls}>Type</label>
          <select id={`${formId}-type`} name="type" form={formId} defaultValue={initial?.type ?? "credit_card"} className={inputCls}>
            {DEBT_TYPES.map(t => <option key={t} value={t}>{t.replace(/_/g, " ").replace(/\b\w/g, c => c.toUpperCase())}</option>)}
          </select>
        </div>
        <div>
          <label htmlFor={`${formId}-account`} className={labelCls}>Linked account (optional)</label>
          <select
            id={`${formId}-account`}
            name="account_id"
            form={formId}
            defaultValue={initial?.account_id ?? ""}
            className={inputCls}
            onChange={(e) => {
              // Auto-fill "Current balance" from the linked account. Plaid
              // reports liability balances as positive numbers, but defensively
              // take abs() in case any provider returns a signed value.
              const acct = accounts.find((a) => a.id === e.target.value);
              const input = document.getElementById(`${formId}-balance`) as HTMLInputElement | null;
              if (!input) return;
              if (acct && acct.current_balance_cents != null) {
                input.value = (Math.abs(acct.current_balance_cents) / 100).toFixed(2);
                onFieldChange("balance");
              }
            }}
          >
            <option value="">None</option>
            {accounts.map(a => <option key={a.id} value={a.id}>{a.name}{a.mask ? ` ····${a.mask}` : ""}</option>)}
          </select>
        </div>
        <div>
          <label htmlFor={`${formId}-balance`} className={labelCls}>
            Current balance <span className="text-rose-500" aria-hidden="true">*</span>
          </label>
          <div className="relative">
            <span className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400 text-sm" aria-hidden="true">$</span>
            <input
              id={`${formId}-balance`}
              name="balance"
              form={formId}
              type="number"
              min="0"
              max="999999999"
              step="0.01"
              defaultValue={initial?.balance_cents != null ? (initial.balance_cents / 100).toFixed(2) : ""}
              placeholder="5000.00"
              aria-required="true"
              aria-describedby={fieldErrors.balance ? `${formId}-balance-err` : undefined}
              aria-invalid={!!fieldErrors.balance}
              onChange={() => onFieldChange("balance")}
              className={`${fieldErrors.balance ? inputErrCls : inputCls} pl-7`}
            />
          </div>
          {fieldErrors.balance && <p id={`${formId}-balance-err`} className={errCls} role="alert">{fieldErrors.balance}</p>}
        </div>
        <div>
          <label htmlFor={`${formId}-original`} className={labelCls}>Original balance</label>
          <div className="relative">
            <span className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400 text-sm" aria-hidden="true">$</span>
            <input
              id={`${formId}-original`}
              name="original_balance"
              form={formId}
              type="number"
              min="0"
              max="999999999"
              step="0.01"
              defaultValue={initial?.original_balance_cents != null ? (initial.original_balance_cents / 100).toFixed(2) : ""}
              placeholder="5000.00"
              aria-describedby={fieldErrors.original_balance ? `${formId}-original-err` : undefined}
              aria-invalid={!!fieldErrors.original_balance}
              onChange={() => onFieldChange("original_balance")}
              className={`${fieldErrors.original_balance ? inputErrCls : inputCls} pl-7`}
            />
          </div>
          {fieldErrors.original_balance && <p id={`${formId}-original-err`} className={errCls} role="alert">{fieldErrors.original_balance}</p>}
        </div>
        <div>
          <label htmlFor={`${formId}-apr`} className={labelCls}>APR (%)</label>
          <input
            id={`${formId}-apr`}
            name="apr"
            form={formId}
            type="number"
            min="0"
            max="100"
            step="0.01"
            defaultValue={initial?.apr_basis_points != null ? (initial.apr_basis_points / 100).toFixed(2) : ""}
            placeholder="21.99"
            aria-describedby={fieldErrors.apr ? `${formId}-apr-err` : `${formId}-apr-hint`}
            aria-invalid={!!fieldErrors.apr}
            onChange={() => onFieldChange("apr")}
            className={fieldErrors.apr ? inputErrCls : inputCls}
          />
          <p id={`${formId}-apr-hint`} className="text-xs text-gray-400 mt-1">Annual percentage rate, 0–100</p>
          {fieldErrors.apr && <p id={`${formId}-apr-err`} className={errCls} role="alert">{fieldErrors.apr}</p>}
        </div>
        <div>
          <label htmlFor={`${formId}-payment`} className={labelCls}>Min monthly payment</label>
          <div className="relative">
            <span className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400 text-sm" aria-hidden="true">$</span>
            <input
              id={`${formId}-payment`}
              name="min_payment"
              form={formId}
              type="number"
              min="0"
              max="999999999"
              step="0.01"
              defaultValue={initial?.min_payment_cents != null ? (initial.min_payment_cents / 100).toFixed(2) : ""}
              placeholder="35.00"
              aria-describedby={fieldErrors.min_payment ? `${formId}-payment-err` : undefined}
              aria-invalid={!!fieldErrors.min_payment}
              onChange={() => onFieldChange("min_payment")}
              className={`${fieldErrors.min_payment ? inputErrCls : inputCls} pl-7`}
            />
          </div>
          {fieldErrors.min_payment && <p id={`${formId}-payment-err`} className={errCls} role="alert">{fieldErrors.min_payment}</p>}
        </div>
        <div>
          <label htmlFor={`${formId}-strategy`} className={labelCls}>Payoff strategy</label>
          <select id={`${formId}-strategy`} name="payoff_strategy" form={formId} defaultValue={initial?.payoff_strategy ?? "avalanche"} className={inputCls}>
            <option value="avalanche">Avalanche (highest APR first)</option>
            <option value="snowball">Snowball (lowest balance first)</option>
          </select>
        </div>
        <div>
          <label htmlFor={`${formId}-treatment`} className={labelCls}>Freedom classification</label>
          <select id={`${formId}-treatment`} name="treatment" form={formId} defaultValue={initial?.treatment ?? "auto"} className={inputCls}>
            <option value="auto">Automatic (by type &amp; APR)</option>
            <option value="payoff">Crush it (debt-free countdown)</option>
            <option value="strategic">Good debt (carry it)</option>
          </select>
          <p className="text-xs text-gray-400 mt-1">How your freedom date treats this debt. Default classifies high-rate debt as &ldquo;crush it&rdquo; and mortgages as &ldquo;good debt.&rdquo;</p>
        </div>
      </div>
      <div className="flex justify-end gap-2 pt-1">
        <button type="button" onClick={onCancel} className="px-4 py-2 text-sm text-gray-500 dark:text-gray-400 hover:text-brand-black dark:hover:text-white rounded-xl hover:bg-stone-100 dark:hover:bg-gray-700 transition-colors">Cancel</button>
        <button
          type="submit"
          form={formId}
          disabled={saving}
          aria-disabled={saving}
          className="px-5 py-2 text-sm font-semibold bg-brand-green text-white rounded-xl hover:bg-emerald-800 transition-colors disabled:opacity-50"
        >
          {saving ? "Saving…" : "Save debt"}
        </button>
      </div>
    </div>
  );
}

export default function GoalsDebtsManager({ goals: initialGoals, debts: initialDebts, accounts, links = [], recurringMerchants = [] }: {
  goals: Goal[]; debts: Debt[]; accounts: Account[];
  links?: TransactionLink[];
  recurringMerchants?: Array<{ merchant: string; typicalCents: number }>;
}) {
  const router = useRouter();
  // Group active links by their target so each card renders only its own.
  const linksByTarget = new Map<string, TransactionLink[]>();
  for (const l of links) {
    const key = `${l.targetKind}:${l.targetId}`;
    const arr = linksByTarget.get(key) ?? [];
    arr.push(l);
    linksByTarget.set(key, arr);
  }
  // Same pattern as AccountsManager — read goals/debts straight from props so
  // router.refresh() + Realtime updates flow through automatically, and use
  // useOptimistic for the delete handlers so a row disappears the moment the
  // user confirms (then snaps back if the server rejects).
  const [goals, removeGoalOptimistically] = useOptimistic(
    initialGoals,
    (current: Goal[], idToRemove: string) => current.filter((g) => g.id !== idToRemove),
  );
  const [debts, removeDebtOptimistically] = useOptimistic(
    initialDebts,
    (current: Debt[], idToRemove: string) => current.filter((d) => d.id !== idToRemove),
  );
  const [saving, setSaving] = useState(false);
  const [serverError, setServerError] = useState("");
  const [showAddGoal, setShowAddGoal] = useState(false);
  const [showAddDebt, setShowAddDebt] = useState(false);
  const [editGoalId, setEditGoalId] = useState<string | null>(null);
  const [editDebtId, setEditDebtId] = useState<string | null>(null);
  const [deletingGoalId, setDeletingGoalId] = useState<string | null>(null);
  const [deletingDebtId, setDeletingDebtId] = useState<string | null>(null);
  const [extraPayments, setExtraPayments] = useState<Record<string, string>>({});
  const [contribAmounts, setContribAmounts] = useState<Record<string, string>>({});
  const [payAmounts, setPayAmounts] = useState<Record<string, string>>({});
  const [busyId, setBusyId] = useState<string | null>(null);
  const [addGoalErrors, setAddGoalErrors] = useState<GoalFieldErrors>(BLANK_GOAL_ERRORS);
  const [editGoalErrors, setEditGoalErrors] = useState<GoalFieldErrors>(BLANK_GOAL_ERRORS);
  const [addDebtErrors, setAddDebtErrors] = useState<DebtFieldErrors>(BLANK_DEBT_ERRORS);
  const [editDebtErrors, setEditDebtErrors] = useState<DebtFieldErrors>(BLANK_DEBT_ERRORS);

  function validateGoalForm(fd: FormData): GoalFieldErrors {
    const targetDate = (fd.get("target_date") as string ?? "").trim();
    const currentAmt = fd.get("current_amount") as string ?? "";
    return {
      name: validateRequired(fd.get("name") as string ?? "", "Goal name"),
      target_amount: validateAmount(fd.get("target_amount") as string ?? "", "Target amount", { allowZero: false }),
      current_amount: currentAmt.trim() ? validateAmount(currentAmt, "Current amount", { allowZero: true }) : null,
      target_date: (() => {
        if (!targetDate) return null;
        // month input gives YYYY-MM — check it's not in the past
        const d = new Date(targetDate + "-01T12:00:00");
        if (isNaN(d.getTime())) return "Target date is not valid";
        const today = new Date(); today.setDate(1); today.setHours(0, 0, 0, 0);
        if (d < today) return "Target date cannot be in the past";
        return null;
      })(),
    };
  }

  function validateDebtForm(fd: FormData): DebtFieldErrors {
    const origBalance = fd.get("original_balance") as string ?? "";
    const minPayment  = fd.get("min_payment") as string ?? "";
    return {
      name: validateRequired(fd.get("name") as string ?? "", "Debt name"),
      balance: validateAmount(fd.get("balance") as string ?? "", "Current balance", { allowZero: true }),
      original_balance: origBalance.trim() ? validateAmount(origBalance, "Original balance", { allowZero: true }) : null,
      apr: validateApr(fd.get("apr") as string ?? ""),
      min_payment: validateAmount(minPayment, "Min payment"),
    };
  }

  async function handleGoalSubmit(e: React.FormEvent<HTMLFormElement>, id?: string) {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    const errors = validateGoalForm(fd);
    if (id) setEditGoalErrors(errors); else setAddGoalErrors(errors);
    if (hasErrors(errors)) return;

    setSaving(true); setServerError("");
    const targetDateRaw = fd.get("target_date") as string;
    const currentAmtStr = fd.get("current_amount") as string;
    const targetAmtStr  = fd.get("target_amount") as string;
    const data: GoalInput = {
      name: fd.get("name") as string,
      type: fd.get("type") as string,
      target_amount: targetAmtStr,
      current_amount: currentAmtStr,
      target_date: targetDateRaw ? `${targetDateRaw}-01` : "",
      account_id: fd.get("account_id") as string,
    };
    let result: Awaited<ReturnType<typeof updateGoal>>;
    try {
      result = id ? await updateGoal(id, data) : await createGoal(data);
    } catch (e) {
      logClientError("goals.save_failed", e, { module: "goals.manager" });
      setSaving(false);
      const msg = "Couldn't reach the server. Check your connection and try again.";
      toast.error(msg); setServerError(msg);
      return;
    }
    setSaving(false);
    if (result.error) { toast.error(result.error); setServerError(result.error); return; }
    const currentAmt = parseFloat(currentAmtStr) || 0;
    const targetAmt  = parseFloat(targetAmtStr) || 0;
    if (targetAmt > 0 && currentAmt >= targetAmt) {
      celebrate(data.name);
    } else {
      toast.success(id ? "Goal updated" : "Goal added");
    }
    // Wrap the post-success state updates + router.refresh() in a transition
    // so Next commits the refreshed RSC payload alongside the local state
    // changes. Goals/debts aren't in the realtime publication, so this is
    // the only path that updates the list after a create or update.
    startTransition(() => {
      setShowAddGoal(false);
      setEditGoalId(null);
      router.refresh();
    });
  }

  async function handleDeleteGoal(id: string, name: string) {
    if (!confirm(`Delete goal "${name}"?`)) return;
    setDeletingGoalId(id);
    // useOptimistic only takes effect inside a transition. The async body
    // keeps the optimistic state visible until the server call resolves.
    startTransition(async () => {
      removeGoalOptimistically(id);
      try {
        const result = await deleteGoal(id);
        setDeletingGoalId(null);
        if (result.error) {
          toast.error(result.error);
          setServerError(result.error);
        } else {
          toast.success("Goal deleted");
          router.refresh();
        }
      } catch (e) {
        // Clear the per-row deleting flag and surface the failure; the
        // optimistic removal reverts when the transition settles + refresh.
        logClientError("goals.delete_failed", e, { module: "goals.manager" });
        setDeletingGoalId(null);
        toast.error("Couldn't delete the goal. Check your connection and try again.");
        router.refresh();
      }
    });
  }

  async function handleDebtSubmit(e: React.FormEvent<HTMLFormElement>, id?: string) {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    const errors = validateDebtForm(fd);
    if (id) setEditDebtErrors(errors); else setAddDebtErrors(errors);
    if (hasErrors(errors)) return;

    setSaving(true); setServerError("");
    const balanceStr = fd.get("balance") as string;
    const data: DebtInput = {
      name: fd.get("name") as string,
      type: fd.get("type") as string,
      balance: balanceStr,
      original_balance: fd.get("original_balance") as string,
      apr: fd.get("apr") as string,
      min_payment: fd.get("min_payment") as string,
      payoff_strategy: fd.get("payoff_strategy") as string,
      account_id: fd.get("account_id") as string,
      treatment: (fd.get("treatment") as string) || "auto",
    };
    let result: Awaited<ReturnType<typeof updateDebt>>;
    try {
      result = id ? await updateDebt(id, data) : await createDebt(data);
    } catch (e) {
      logClientError("debts.save_failed", e, { module: "goals.manager" });
      setSaving(false);
      const msg = "Couldn't reach the server. Check your connection and try again.";
      toast.error(msg); setServerError(msg);
      return;
    }
    setSaving(false);
    if (result.error) { toast.error(result.error); setServerError(result.error); return; }
    const balance = parseFloat(balanceStr) || 0;
    if (balance === 0) {
      celebrate(data.name + " paid off");
    } else {
      toast.success(id ? "Debt updated" : "Debt added");
    }
    // Same reasoning as the goal handler — wrap the state updates and the
    // refresh in a transition so the new RSC payload commits with the form
    // close.
    startTransition(() => {
      setShowAddDebt(false);
      setEditDebtId(null);
      router.refresh();
    });
  }

  async function handleDeleteDebt(id: string, name: string) {
    if (!confirm(`Delete debt "${name}"?`)) return;
    setDeletingDebtId(id);
    startTransition(async () => {
      removeDebtOptimistically(id);
      try {
        const result = await deleteDebt(id);
        setDeletingDebtId(null);
        if (result.error) {
          toast.error(result.error);
          setServerError(result.error);
        } else {
          toast.success("Debt deleted");
          router.refresh();
        }
      } catch (e) {
        logClientError("debts.delete_failed", e, { module: "goals.manager" });
        setDeletingDebtId(null);
        toast.error("Couldn't delete the debt. Check your connection and try again.");
        router.refresh();
      }
    });
  }

  async function handleAddContribution(goalId: string, goalName: string) {
    const raw = contribAmounts[goalId] ?? "";
    const dollars = parseFloat(raw);
    if (!raw.trim() || isNaN(dollars) || dollars <= 0) {
      toast.error("Enter an amount greater than $0");
      return;
    }
    const amount = Math.round(dollars * 100);
    setBusyId(goalId); setServerError("");
    try {
      const res = await fetch(`/api/goals/${goalId}/contribute`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ amount }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({})) as { error?: string };
        throw new Error(data.error ?? "Could not add money");
      }
      const data = await res.json() as { completed?: boolean };
      setContribAmounts(prev => ({ ...prev, [goalId]: "" }));
      if (data.completed) celebrate(goalName);
      else toast.success(`Added ${fmt(amount)} to ${goalName}`);
      startTransition(() => router.refresh());
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Could not add money";
      toast.error(msg); setServerError(msg);
    } finally {
      setBusyId(null);
    }
  }

  async function handleLogPayment(debtId: string, debtName: string) {
    const raw = payAmounts[debtId] ?? "";
    const dollars = parseFloat(raw);
    if (!raw.trim() || isNaN(dollars) || dollars <= 0) {
      toast.error("Enter an amount greater than $0");
      return;
    }
    const amount = Math.round(dollars * 100);
    setBusyId(debtId); setServerError("");
    try {
      const res = await fetch(`/api/debts/${debtId}/pay`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ amount }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({})) as { error?: string };
        throw new Error(data.error ?? "Could not log payment");
      }
      const data = await res.json() as { paidOff?: boolean };
      setPayAmounts(prev => ({ ...prev, [debtId]: "" }));
      if (data.paidOff) celebrate(debtName + " paid off");
      else toast.success(`Logged ${fmt(amount)} payment to ${debtName}`);
      startTransition(() => router.refresh());
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Could not log payment";
      toast.error(msg); setServerError(msg);
    } finally {
      setBusyId(null);
    }
  }

  const totalDebt = debts.reduce(
    (s, d) => s + resolveDebtBalanceCents({
      accountId: d.account_id,
      accountBalanceCents: d.account_balance_cents,
      balanceCents: d.balance_cents,
    }),
    0,
  );
  const totalMinPayment = debts.reduce((s, d) => s + d.min_payment_cents, 0);

  return (
    <div className="space-y-8">
      {serverError && (
        <p className="text-sm text-rose-600 bg-rose-50 border border-rose-200 rounded-xl px-4 py-3" role="alert">
          {serverError}
        </p>
      )}

      {/* ── Goals ── */}
      <section aria-label="Savings goals">
        <div className="flex items-center justify-between mb-4">
          <h2 className="text-lg font-bold text-brand-black dark:text-white">Savings Goals</h2>
          <button
            onClick={() => { setShowAddGoal(true); setEditGoalId(null); setAddGoalErrors(BLANK_GOAL_ERRORS); }}
            className="flex items-center gap-1.5 text-sm font-semibold text-brand-green hover:text-brand-gold transition-colors"
          >
            <span className="text-lg leading-none" aria-hidden="true">+</span> Add goal
          </button>
        </div>

        {showAddGoal && (
          <div className="mb-4">
            <form id="add-goal-form" onSubmit={e => handleGoalSubmit(e)} noValidate aria-label="Add goal" />
            <GoalFormCard
              formId="add-goal-form"
              accounts={accounts}
              onSave={async () => {}}
              onCancel={() => { setShowAddGoal(false); setAddGoalErrors(BLANK_GOAL_ERRORS); }}
              saving={saving}
              fieldErrors={addGoalErrors}
              onFieldChange={field => setAddGoalErrors(f => ({ ...f, [field]: null }))}
            />
          </div>
        )}

        {goals.length === 0 && !showAddGoal ? (
          <div className="bg-white dark:bg-gray-900 rounded-2xl border border-stone-200/70 dark:border-gray-800 shadow-sm dark:shadow-none p-10 text-center">
            <div className="w-14 h-14 rounded-2xl bg-brand-green/10 text-brand-green flex items-center justify-center mx-auto mb-4 text-2xl" aria-hidden="true">🎯</div>
            <p className="text-sm font-semibold text-brand-black dark:text-white mb-1">No goals yet</p>
            <p className="text-xs text-gray-500 dark:text-gray-400 mb-5 max-w-xs mx-auto">
              Set a savings target — emergency fund, vacation, home down payment — and track your progress month by month.
            </p>
            <button
              onClick={() => setShowAddGoal(true)}
              className="inline-flex items-center gap-1.5 px-4 py-2 bg-brand-green text-white rounded-xl text-sm font-semibold hover:bg-brand-green/90 transition-colors"
            >
              <span className="text-lg leading-none" aria-hidden="true">+</span> Add your first goal
            </button>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {goals.map(g => {
              // For account-linked goals, progress is the live balance delta
              // (account_balance - starting_balance), matching /api/goals and
              // resolveGoalCurrentCents. current_amount_cents is only the
              // running total for non-linked goals.
              const currentCents = resolveGoalCurrentCents({
                accountId:            g.account_id,
                startingBalanceCents: g.starting_balance_cents,
                accountBalanceCents:  g.account_balance_cents,
                currentAmountCents:   g.current_amount_cents,
              });
              const progress = pct(currentCents, g.target_amount_cents);
              const mos = g.target_date ? monthsUntil(g.target_date) : null;
              const needed = Math.max(0, g.target_amount_cents - currentCents);
              const monthlyAmt = mos && mos > 0 ? Math.ceil(needed / mos) : null;

              if (editGoalId === g.id) {
                return (
                  <div key={g.id} className="md:col-span-2">
                    <form id={`edit-goal-${g.id}`} onSubmit={e => handleGoalSubmit(e, g.id)} noValidate aria-label={`Edit goal ${g.name}`} />
                    <GoalFormCard
                      formId={`edit-goal-${g.id}`}
                      initial={g}
                      accounts={accounts}
                      onSave={async () => {}}
                      onCancel={() => { setEditGoalId(null); setEditGoalErrors(BLANK_GOAL_ERRORS); }}
                      saving={saving}
                      fieldErrors={editGoalErrors}
                      onFieldChange={field => setEditGoalErrors(f => ({ ...f, [field]: null }))}
                    />
                  </div>
                );
              }

              return (
                <div key={g.id} className="bg-white dark:bg-gray-900 rounded-2xl border border-stone-200/70 dark:border-gray-800 shadow-sm dark:shadow-none p-6 flex flex-col gap-4">
                  <div className="flex items-start justify-between">
                    <div>
                      <p className="font-bold text-brand-black dark:text-white">{g.name}</p>
                      {g.accounts && <p className="text-xs text-gray-500 dark:text-gray-400 mt-0.5">{g.accounts.name}</p>}
                    </div>
                    <div className="flex items-center gap-1">
                      <span className={`text-xs font-semibold px-2.5 py-1 rounded-full ${GOAL_TYPE_COLOR[g.type] ?? "bg-stone-100 dark:bg-gray-800 text-gray-600 dark:text-gray-300"}`}>
                        {GOAL_TYPE_LABEL[g.type] ?? g.type}
                      </span>
                      <button
                        onClick={() => { setEditGoalId(g.id); setShowAddGoal(false); setEditGoalErrors(BLANK_GOAL_ERRORS); }}
                        disabled={deletingGoalId === g.id}
                        className="p-2 text-gray-300 dark:text-gray-600 hover:text-brand-green rounded-lg hover:bg-stone-100 dark:hover:bg-gray-800 transition-colors ml-1 disabled:opacity-30 min-w-[44px] min-h-[44px] flex items-center justify-center"
                        aria-label={`Edit goal ${g.name}`}
                      >
                        <EditIcon />
                      </button>
                      <button
                        onClick={() => handleDeleteGoal(g.id, g.name)}
                        disabled={deletingGoalId === g.id}
                        className="p-2 text-gray-300 dark:text-gray-600 hover:text-rose-500 rounded-lg hover:bg-rose-50 dark:hover:bg-rose-950/30 transition-colors disabled:opacity-30 min-w-[44px] min-h-[44px] flex items-center justify-center"
                        aria-label={`Delete goal ${g.name}`}
                      >
                        {deletingGoalId === g.id
                          ? <span className="w-4 h-4 border-2 border-rose-300 border-t-rose-500 rounded-full animate-spin inline-block" aria-hidden="true" />
                          : <TrashIcon />}
                      </button>
                    </div>
                  </div>
                  <div>
                    <div className="flex justify-between items-end mb-2">
                      <span className="text-2xl font-bold text-brand-black dark:text-white">{fmt(currentCents)}</span>
                      <span className="text-sm text-gray-500 dark:text-gray-400">of {fmt(g.target_amount_cents)}</span>
                    </div>
                    <div className="w-full bg-stone-100 dark:bg-gray-800 rounded-full h-2.5" role="progressbar" aria-valuenow={progress} aria-valuemin={0} aria-valuemax={100} aria-label={`${g.name} progress`}>
                      <div className="h-2.5 rounded-full bg-brand-green" style={{ width: `${progress}%` }} />
                    </div>
                    <div className="flex justify-between text-xs text-gray-500 dark:text-gray-400 mt-1.5">
                      <span>{progress}% funded</span>
                      <span>{fmt(needed)} to go</span>
                    </div>
                  </div>
                  {g.account_id ? (
                    <p className="text-xs text-gray-400 dark:text-gray-500 -mt-1">
                      Synced from {g.accounts?.name || "linked account"} — progress updates automatically.
                    </p>
                  ) : (
                    <div className="flex items-center gap-2">
                      <div className="relative flex-1">
                        <span className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400 text-sm" aria-hidden="true">$</span>
                        <input
                          type="number"
                          min="0.01"
                          max="999999999"
                          step="0.01"
                          placeholder="Add money"
                          value={contribAmounts[g.id] ?? ""}
                          onChange={e => setContribAmounts(prev => ({ ...prev, [g.id]: e.target.value }))}
                          onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); handleAddContribution(g.id, g.name); } }}
                          aria-label={`Add money to ${g.name}`}
                          disabled={busyId === g.id}
                          className={`${inputCls} pl-7 py-1.5`}
                        />
                      </div>
                      <button
                        type="button"
                        onClick={() => handleAddContribution(g.id, g.name)}
                        disabled={busyId === g.id}
                        className="px-4 py-1.5 text-sm font-semibold bg-brand-green text-white rounded-xl hover:bg-emerald-800 transition-colors disabled:opacity-50 whitespace-nowrap"
                      >
                        {busyId === g.id ? "Adding…" : "Add"}
                      </button>
                    </div>
                  )}
                  {!g.account_id && <LedgerHistory kind="goal" id={g.id} />}
                  {!g.account_id && (
                    <AutoLinkPanel
                      targetKind="goal"
                      targetId={g.id}
                      targetName={g.name}
                      links={linksByTarget.get(`goal:${g.id}`) ?? []}
                      merchants={recurringMerchants}
                    />
                  )}
                  {g.target_date && (
                    <div className="bg-brand-green/5 border border-brand-green/10 rounded-xl px-4 py-3 text-xs space-y-1">
                      <div className="flex justify-between text-gray-600 dark:text-gray-300">
                        <span>Target date</span>
                        <span className="font-medium">{new Date(g.target_date + "T12:00:00").toLocaleDateString("en-US", { month: "long", year: "numeric" })}</span>
                      </div>
                      {mos !== null && <div className="flex justify-between text-gray-600 dark:text-gray-300"><span>Time remaining</span><span className="font-medium">{mos} month{mos !== 1 ? "s" : ""}</span></div>}
                      {monthlyAmt && monthlyAmt > 0 && (
                        <div className="flex justify-between text-brand-green font-semibold pt-0.5 border-t border-brand-green/10">
                          <span>Save per month</span><span>{fmt(monthlyAmt)}</span>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* ── Debts ── */}
      <section aria-label="Debt payoff">
        <div className="flex items-center justify-between mb-4">
          <div>
            <h2 className="text-lg font-bold text-brand-black dark:text-white">Debt Payoff</h2>
            {debts.length > 0 && (
              <p className="text-xs text-gray-500 dark:text-gray-400 mt-0.5">
                Total: <span className="font-semibold text-rose-600">{fmt(totalDebt)}</span>
                {" · "}Min payments: <span className="font-semibold dark:text-white">{fmt(totalMinPayment)}/mo</span>
              </p>
            )}
          </div>
          <button
            onClick={() => { setShowAddDebt(true); setEditDebtId(null); setAddDebtErrors(BLANK_DEBT_ERRORS); }}
            className="flex items-center gap-1.5 text-sm font-semibold text-brand-green hover:text-brand-gold transition-colors"
          >
            <span className="text-lg leading-none" aria-hidden="true">+</span> Add debt
          </button>
        </div>

        {showAddDebt && (
          <div className="mb-4">
            <form id="add-debt-form" onSubmit={e => handleDebtSubmit(e)} noValidate aria-label="Add debt" />
            <DebtFormCard
              formId="add-debt-form"
              accounts={accounts}
              onSave={async () => {}}
              onCancel={() => { setShowAddDebt(false); setAddDebtErrors(BLANK_DEBT_ERRORS); }}
              saving={saving}
              fieldErrors={addDebtErrors}
              onFieldChange={field => setAddDebtErrors(f => ({ ...f, [field]: null }))}
            />
          </div>
        )}

        {debts.length === 0 && !showAddDebt ? (
          <div className="bg-white dark:bg-gray-900 rounded-2xl border border-stone-200/70 dark:border-gray-800 shadow-sm dark:shadow-none p-10 text-center">
            <div className="w-14 h-14 rounded-2xl bg-rose-50 text-rose-500 flex items-center justify-center mx-auto mb-4 text-2xl" aria-hidden="true">💳</div>
            <p className="text-sm font-semibold text-brand-black dark:text-white mb-1">No debts tracked</p>
            <p className="text-xs text-gray-500 dark:text-gray-400 mb-5 max-w-xs mx-auto">
              Add your credit cards, loans, and other debts to see your payoff timeline and choose the best strategy.
            </p>
            <button
              onClick={() => setShowAddDebt(true)}
              className="inline-flex items-center gap-1.5 px-4 py-2 bg-brand-green text-white rounded-xl text-sm font-semibold hover:bg-brand-green/90 transition-colors"
            >
              <span className="text-lg leading-none" aria-hidden="true">+</span> Add a debt
            </button>
          </div>
        ) : (
          <div className="bg-white dark:bg-gray-900 rounded-2xl border border-stone-200/70 dark:border-gray-800 shadow-sm dark:shadow-none divide-y divide-stone-100 dark:divide-gray-800 overflow-hidden">
            {debts.map(d => {
              // Linked debts track the live account balance; non-linked use
              // the stored balance (maintained by the edit form + /pay).
              const displayBalance = resolveDebtBalanceCents({
                accountId: d.account_id,
                accountBalanceCents: d.account_balance_cents,
                balanceCents: d.balance_cents,
              });
              const paid = d.original_balance_cents - displayBalance;
              const progress = pct(paid, d.original_balance_cents);
              const apr = (d.apr_basis_points / 100).toFixed(2);

              if (editDebtId === d.id) {
                return (
                  <div key={d.id} className="p-4">
                    <form id={`edit-debt-${d.id}`} onSubmit={e => handleDebtSubmit(e, d.id)} noValidate aria-label={`Edit debt ${d.name}`} />
                    <DebtFormCard
                      formId={`edit-debt-${d.id}`}
                      initial={d}
                      accounts={accounts}
                      onSave={async () => {}}
                      onCancel={() => { setEditDebtId(null); setEditDebtErrors(BLANK_DEBT_ERRORS); }}
                      saving={saving}
                      fieldErrors={editDebtErrors}
                      onFieldChange={field => setEditDebtErrors(f => ({ ...f, [field]: null }))}
                    />
                  </div>
                );
              }

              const projection = calcPayoff(displayBalance, d.apr_basis_points, d.min_payment_cents);
              const extraDollars = parseFloat(extraPayments[d.id] ?? "") || 0;
              const extraCents = Math.round(extraDollars * 100);
              const projectionExtra = extraCents > 0
                ? calcPayoff(displayBalance, d.apr_basis_points, d.min_payment_cents + extraCents)
                : null;
              const monthsSaved = projection && projectionExtra ? projection.months - projectionExtra.months : null;
              const interestSaved = projection && projectionExtra ? projection.totalInterestCents - projectionExtra.totalInterestCents : null;

              return (
                <div key={d.id} className="px-6 py-5">
                  <div className="flex items-start justify-between mb-3">
                    <div>
                      <p className="font-semibold text-brand-black dark:text-white">{d.name}</p>
                      <div className="flex items-center gap-2 mt-0.5">
                        <span className="text-xs text-gray-500 dark:text-gray-400">{d.type.replace(/_/g, " ").replace(/\b\w/g, c => c.toUpperCase())}</span>
                        {d.apr_basis_points > 0 && (
                          <><span className="text-gray-200 dark:text-gray-700" aria-hidden="true">·</span>
                          <span className={`text-xs font-semibold ${d.apr_basis_points > 1500 ? "text-rose-600" : "text-gray-500 dark:text-gray-400"}`}>{apr}% APR</span></>
                        )}
                        <span className="text-gray-200 dark:text-gray-700" aria-hidden="true">·</span>
                        <span className="text-xs px-1.5 py-0.5 rounded bg-stone-100 dark:bg-gray-800 text-gray-500 dark:text-gray-400">{d.payoff_strategy.charAt(0).toUpperCase() + d.payoff_strategy.slice(1)}</span>
                        {d.treatment === "payoff" && (
                          <><span className="text-gray-200 dark:text-gray-700" aria-hidden="true">·</span>
                          <span className="text-xs px-1.5 py-0.5 rounded bg-rose-50 dark:bg-rose-950/40 text-rose-600 dark:text-rose-400" title="Forced into your debt-free countdown">Crush it</span></>
                        )}
                        {d.treatment === "strategic" && (
                          <><span className="text-gray-200 dark:text-gray-700" aria-hidden="true">·</span>
                          <span className="text-xs px-1.5 py-0.5 rounded bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-400" title="Carried on purpose — excluded from your debt-free countdown">Good debt</span></>
                        )}
                      </div>
                    </div>
                    <div className="flex items-start gap-1">
                      <div className="text-right mr-2">
                        <p className="font-bold text-rose-600">{fmt(displayBalance)}</p>
                        <p className="text-xs text-gray-500 dark:text-gray-400 mt-0.5">Min: {fmt(d.min_payment_cents)}/mo</p>
                      </div>
                      <button
                        onClick={() => { setEditDebtId(d.id); setShowAddDebt(false); setEditDebtErrors(BLANK_DEBT_ERRORS); }}
                        disabled={deletingDebtId === d.id}
                        className="p-2 text-gray-300 dark:text-gray-600 hover:text-brand-green rounded-lg hover:bg-stone-100 dark:hover:bg-gray-800 transition-colors disabled:opacity-30 min-w-[44px] min-h-[44px] flex items-center justify-center"
                        aria-label={`Edit debt ${d.name}`}
                      >
                        <EditIcon />
                      </button>
                      <button
                        onClick={() => handleDeleteDebt(d.id, d.name)}
                        disabled={deletingDebtId === d.id}
                        className="p-2 text-gray-300 dark:text-gray-600 hover:text-rose-500 rounded-lg hover:bg-rose-50 dark:hover:bg-rose-950/30 transition-colors disabled:opacity-30 min-w-[44px] min-h-[44px] flex items-center justify-center"
                        aria-label={`Delete debt ${d.name}`}
                      >
                        {deletingDebtId === d.id
                          ? <span className="w-4 h-4 border-2 border-rose-300 border-t-rose-500 rounded-full animate-spin inline-block" aria-hidden="true" />
                          : <TrashIcon />}
                      </button>
                    </div>
                  </div>
                  <div className="w-full bg-stone-100 dark:bg-gray-800 rounded-full h-2" role="progressbar" aria-valuenow={progress} aria-valuemin={0} aria-valuemax={100} aria-label={`${d.name} payoff progress`}>
                    <div className="h-2 rounded-full bg-rose-400" style={{ width: `${progress}%` }} />
                  </div>
                  <div className="flex justify-between text-xs text-gray-500 dark:text-gray-400 mt-1.5">
                    <span>{progress}% paid off</span>
                    <span>{fmt(Math.max(0, paid))} of {fmt(d.original_balance_cents)} paid</span>
                  </div>

                  {d.account_id ? (
                    <p className="mt-3 text-xs text-gray-400 dark:text-gray-500">
                      Synced from {d.accounts?.name || "linked account"} — balance updates automatically.
                    </p>
                  ) : (
                    <div className="mt-3 flex items-center gap-2">
                      <div className="relative flex-1">
                        <span className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400 text-sm" aria-hidden="true">$</span>
                        <input
                          type="number"
                          min="0.01"
                          max="999999999"
                          step="0.01"
                          placeholder="Log a payment"
                          value={payAmounts[d.id] ?? ""}
                          onChange={e => setPayAmounts(prev => ({ ...prev, [d.id]: e.target.value }))}
                          onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); handleLogPayment(d.id, d.name); } }}
                          aria-label={`Log a payment for ${d.name}`}
                          disabled={busyId === d.id}
                          className={`${inputCls} pl-7 py-1.5`}
                        />
                      </div>
                      <button
                        type="button"
                        onClick={() => handleLogPayment(d.id, d.name)}
                        disabled={busyId === d.id}
                        className="px-4 py-1.5 text-sm font-semibold bg-brand-green text-white rounded-xl hover:bg-emerald-800 transition-colors disabled:opacity-50 whitespace-nowrap"
                      >
                        {busyId === d.id ? "Saving…" : "Pay"}
                      </button>
                    </div>
                  )}

                  {!d.account_id && (
                    <div className="mt-2">
                      <LedgerHistory kind="debt" id={d.id} />
                    </div>
                  )}

                  {!d.account_id && (
                    <AutoLinkPanel
                      targetKind="debt"
                      targetId={d.id}
                      targetName={d.name}
                      links={linksByTarget.get(`debt:${d.id}`) ?? []}
                      merchants={recurringMerchants}
                    />
                  )}

                  {projection && (
                    <div className="mt-3 bg-rose-50 dark:bg-rose-950/30 border border-rose-100 dark:border-rose-900/40 rounded-xl px-4 py-3 text-xs space-y-1.5">
                      <p className="font-semibold text-rose-700 dark:text-rose-400 mb-1">Payoff projection · min payments only</p>
                      <div className="flex justify-between text-gray-600 dark:text-gray-300">
                        <span>Paid off in</span>
                        <span className="font-medium">
                          {projection.months >= 12
                            ? `${Math.floor(projection.months / 12)}y ${projection.months % 12}mo`
                            : `${projection.months} month${projection.months !== 1 ? "s" : ""}`}
                        </span>
                      </div>
                      <div className="flex justify-between text-gray-600 dark:text-gray-300">
                        <span>Payoff date</span>
                        <span className="font-medium">
                          {new Date(new Date().getFullYear(), new Date().getMonth() + projection.months, 1)
                            .toLocaleDateString("en-US", { month: "short", year: "numeric" })}
                        </span>
                      </div>
                      <div className="flex justify-between text-rose-600 font-semibold pt-1 border-t border-rose-100 dark:border-rose-900/40">
                        <span>Total interest paid</span>
                        <span>{fmt(projection.totalInterestCents)}</span>
                      </div>
                    </div>
                  )}

                  {/* Extra payment simulator */}
                  <div className="mt-3 border border-stone-200 dark:border-gray-700 rounded-xl px-4 py-3">
                    <p className="text-xs font-semibold text-gray-500 dark:text-gray-400 mb-2" id={`extra-label-${d.id}`}>Extra payment simulator</p>
                    <div className="flex items-center gap-2">
                      <span className="text-xs text-gray-500 dark:text-gray-400" aria-hidden="true">+$</span>
                      <input
                        type="number"
                        min="0"
                        max="999999999"
                        step="10"
                        placeholder="0"
                        value={extraPayments[d.id] ?? ""}
                        onChange={e => setExtraPayments(prev => ({ ...prev, [d.id]: e.target.value }))}
                        aria-labelledby={`extra-label-${d.id}`}
                        aria-label={`Extra monthly payment for ${d.name}`}
                        className="w-24 px-2 py-1 border border-stone-200 dark:border-gray-600 rounded-lg text-xs text-brand-black dark:text-white focus:outline-none focus:ring-2 focus:ring-brand-green bg-white dark:bg-gray-800"
                      />
                      <span className="text-xs text-gray-500 dark:text-gray-400">extra/mo</span>
                    </div>
                    {projectionExtra && monthsSaved !== null && interestSaved !== null && (
                      <div className="mt-2 space-y-1">
                        <div className="flex justify-between text-xs">
                          <span className="text-gray-500 dark:text-gray-400">New payoff</span>
                          <span className="font-medium text-brand-green">
                            {projectionExtra.months >= 12
                              ? `${Math.floor(projectionExtra.months / 12)}y ${projectionExtra.months % 12}mo`
                              : `${projectionExtra.months} month${projectionExtra.months !== 1 ? "s" : ""}`}
                          </span>
                        </div>
                        <div className="flex justify-between text-xs">
                          <span className="text-gray-500 dark:text-gray-400">Time saved</span>
                          <span className="font-semibold text-brand-green">
                            {monthsSaved >= 12
                              ? `${Math.floor(monthsSaved / 12)}y ${monthsSaved % 12}mo`
                              : `${monthsSaved} month${monthsSaved !== 1 ? "s" : ""}`}
                          </span>
                        </div>
                        <div className="flex justify-between text-xs pt-1 border-t border-stone-100 dark:border-gray-700">
                          <span className="text-gray-500 dark:text-gray-400">Interest saved</span>
                          <span className="font-semibold text-brand-green">{fmt(interestSaved)}</span>
                        </div>
                      </div>
                    )}
                  </div>
                  {projection && (
                    <p className="mt-2 text-[10px] leading-snug text-gray-400 dark:text-gray-500">
                      Estimate only — assumes a fixed APR and that you keep paying at least the minimum each month. Not financial advice.
                    </p>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}

function EditIcon() {
  return <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z" /></svg>;
}
function TrashIcon() {
  return <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" /></svg>;
}
