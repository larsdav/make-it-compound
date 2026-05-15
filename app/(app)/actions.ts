"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { z } from "zod";

async function getUser() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/auth/sign-in");
  return { supabase, user };
}

// ── Profile ──────────────────────────────────────────────────────────────────

const profileSchema = z.object({
  full_name: z.string().max(100),
  household_size: z.string().regex(/^\d*$/),
  monthly_income: z.string().regex(/^\d*\.?\d{0,2}$/),
});

export async function updateProfile(input: {
  full_name: string;
  household_size: string;
  monthly_income: string;
}) {
  if (!profileSchema.safeParse(input).success) return { error: "Invalid input" };
  const { supabase, user } = await getUser();

  const { error } = await supabase.from("profiles").update({
    full_name: input.full_name || null,
    household_size: input.household_size ? parseInt(input.household_size) : null,
    monthly_income_cents: input.monthly_income ? Math.round(parseFloat(input.monthly_income) * 100) : null,
  }).eq("id", user.id);

  if (error) return { error: error.message };
  revalidatePath("/app/settings");
  return {};
}

// ── Budget ───────────────────────────────────────────────────────────────────

const budgetItemSchema = z.object({
  category_id: z.string().uuid(),
  month: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  amount_cents: z.number().int().min(0).max(100_000_00),
});

export async function upsertBudgets(
  items: { category_id: string; month: string; amount_cents: number }[]
) {
  if (!z.array(budgetItemSchema).safeParse(items).success) return { error: "Invalid budget data" };
  const { supabase, user } = await getUser();

  const rows = items.map(i => ({ ...i, user_id: user.id }));
  const { error } = await supabase
    .from("budgets")
    .upsert(rows, { onConflict: "user_id,category_id,month" });

  if (error) return { error: error.message };
  revalidatePath("/app/budget");
  return {};
}

export async function copyLastMonthBudget(currentMonthStart: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(currentMonthStart)) return { error: "Invalid month" };
  const { supabase, user } = await getUser();

  const [year, mon] = currentMonthStart.split("-").map(Number);
  const prevDate = new Date(year, mon - 2, 1);
  const prevMonthStart = `${prevDate.getFullYear()}-${String(prevDate.getMonth() + 1).padStart(2, "0")}-01`;

  const { data: prevBudgets, error: fetchErr } = await supabase
    .from("budgets")
    .select("category_id, amount_cents")
    .eq("month", prevMonthStart);

  if (fetchErr) return { error: fetchErr.message };
  if (!prevBudgets || prevBudgets.length === 0) return { error: "No budget found for last month." };

  const rows = prevBudgets.map(b => ({
    user_id: user.id,
    category_id: b.category_id,
    month: currentMonthStart,
    amount_cents: b.amount_cents,
  }));

  const { error } = await supabase
    .from("budgets")
    .upsert(rows, { onConflict: "user_id,category_id,month" });

  if (error) return { error: error.message };
  revalidatePath("/app/budget");
  return {};
}

export async function deleteBudget(id: string) {
  if (!z.string().uuid().safeParse(id).success) return { error: "Invalid id" };
  const { supabase, user } = await getUser();

  const { error } = await supabase.from("budgets").delete().eq("id", id).eq("user_id", user.id);
  if (error) return { error: error.message };
  revalidatePath("/app/budget");
  return {};
}

// ── Goals ────────────────────────────────────────────────────────────────────

export type GoalInput = {
  name: string;
  type: string;
  target_amount: string;
  current_amount: string;
  target_date: string;
  account_id: string;
};

const goalSchema = z.object({
  name: z.string().min(1).max(100),
  type: z.string().max(50),
  target_amount: z.string().regex(/^\d*\.?\d{0,2}$/),
  current_amount: z.string().regex(/^\d*\.?\d{0,2}$/),
  target_date: z.string().regex(/^(\d{4}-\d{2}-\d{2})?$/),
  account_id: z.string(),
});

export async function createGoal(input: GoalInput) {
  if (!goalSchema.safeParse(input).success) return { error: "Invalid input" };
  const { supabase, user } = await getUser();

  const { error } = await supabase.from("goals").insert({
    user_id: user.id,
    name: input.name,
    type: input.type,
    target_amount_cents: Math.round(parseFloat(input.target_amount || "0") * 100),
    current_amount_cents: Math.round(parseFloat(input.current_amount || "0") * 100),
    target_date: input.target_date || null,
    account_id: input.account_id || null,
    status: "active",
  });

  if (error) return { error: error.message };
  revalidatePath("/app/goals");
  return {};
}

export async function updateGoal(id: string, input: GoalInput) {
  if (!z.string().uuid().safeParse(id).success) return { error: "Invalid id" };
  if (!goalSchema.safeParse(input).success) return { error: "Invalid input" };
  const { supabase, user } = await getUser();

  const { error } = await supabase.from("goals").update({
    name: input.name,
    type: input.type,
    target_amount_cents: Math.round(parseFloat(input.target_amount || "0") * 100),
    current_amount_cents: Math.round(parseFloat(input.current_amount || "0") * 100),
    target_date: input.target_date || null,
    account_id: input.account_id || null,
  }).eq("id", id).eq("user_id", user.id);

  if (error) return { error: error.message };
  revalidatePath("/app/goals");
  return {};
}

export async function deleteGoal(id: string) {
  if (!z.string().uuid().safeParse(id).success) return { error: "Invalid id" };
  const { supabase, user } = await getUser();

  const { error } = await supabase.from("goals").delete().eq("id", id).eq("user_id", user.id);
  if (error) return { error: error.message };
  revalidatePath("/app/goals");
  return {};
}

// ── Debts ────────────────────────────────────────────────────────────────────

export type DebtInput = {
  name: string;
  type: string;
  balance: string;
  original_balance: string;
  apr: string;
  min_payment: string;
  payoff_strategy: string;
  account_id: string;
};

const debtSchema = z.object({
  name: z.string().min(1).max(100),
  type: z.string().max(50),
  balance: z.string().regex(/^\d*\.?\d{0,2}$/),
  original_balance: z.string().regex(/^\d*\.?\d{0,2}$/),
  apr: z.string().regex(/^\d*\.?\d{0,4}$/),
  min_payment: z.string().regex(/^\d*\.?\d{0,2}$/),
  payoff_strategy: z.enum(["avalanche", "snowball", ""]),
  account_id: z.string(),
});

export async function createDebt(input: DebtInput) {
  if (!debtSchema.safeParse(input).success) return { error: "Invalid input" };
  const { supabase, user } = await getUser();

  const { error } = await supabase.from("debts").insert({
    user_id: user.id,
    name: input.name,
    type: input.type,
    balance_cents: Math.round(parseFloat(input.balance || "0") * 100),
    original_balance_cents: Math.round(parseFloat(input.original_balance || "0") * 100),
    apr_basis_points: Math.round(parseFloat(input.apr || "0") * 100),
    min_payment_cents: Math.round(parseFloat(input.min_payment || "0") * 100),
    payoff_strategy: input.payoff_strategy,
    account_id: input.account_id || null,
  });

  if (error) return { error: error.message };
  revalidatePath("/app/goals");
  return {};
}

export async function updateDebt(id: string, input: DebtInput) {
  if (!z.string().uuid().safeParse(id).success) return { error: "Invalid id" };
  if (!debtSchema.safeParse(input).success) return { error: "Invalid input" };
  const { supabase, user } = await getUser();

  const { error } = await supabase.from("debts").update({
    name: input.name,
    type: input.type,
    balance_cents: Math.round(parseFloat(input.balance || "0") * 100),
    original_balance_cents: Math.round(parseFloat(input.original_balance || "0") * 100),
    apr_basis_points: Math.round(parseFloat(input.apr || "0") * 100),
    min_payment_cents: Math.round(parseFloat(input.min_payment || "0") * 100),
    payoff_strategy: input.payoff_strategy,
    account_id: input.account_id || null,
  }).eq("id", id).eq("user_id", user.id);

  if (error) return { error: error.message };
  revalidatePath("/app/goals");
  return {};
}

export async function deleteDebt(id: string) {
  if (!z.string().uuid().safeParse(id).success) return { error: "Invalid id" };
  const { supabase, user } = await getUser();

  const { error } = await supabase.from("debts").delete().eq("id", id).eq("user_id", user.id);
  if (error) return { error: error.message };
  revalidatePath("/app/goals");
  return {};
}

// ── Transactions ─────────────────────────────────────────────────────────────

export async function updateTransactionCategory(id: string, category_id: string | null) {
  if (!z.string().uuid().safeParse(id).success) return { error: "Invalid id" };
  if (category_id !== null && !z.string().uuid().safeParse(category_id).success) return { error: "Invalid category" };
  const { supabase, user } = await getUser();

  const { error } = await supabase
    .from("transactions")
    .update({ category_id })
    .eq("id", id)
    .eq("user_id", user.id);

  if (error) return { error: error.message };
  revalidatePath("/app/transactions");
  revalidatePath("/app/budget");
  revalidatePath("/app");
  return {};
}

export async function updateTransactionNote(id: string, notes: string) {
  if (!z.string().uuid().safeParse(id).success) return { error: "Invalid id" };
  if (!z.string().max(500).safeParse(notes).success) return { error: "Note too long" };
  const { supabase, user } = await getUser();

  const { error } = await supabase
    .from("transactions")
    .update({ notes: notes || null })
    .eq("id", id)
    .eq("user_id", user.id);

  if (error) return { error: error.message };
  revalidatePath("/app/transactions");
  return {};
}

// ── Net Worth Snapshots ───────────────────────────────────────────────────────

export async function upsertNetWorthSnapshot(net_worth_cents: number, assets_cents: number, debts_cents: number) {
  const { supabase, user } = await getUser();

  const now = new Date();
  const month = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-01`;

  const { error } = await supabase
    .from("net_worth_snapshots")
    .upsert({ user_id: user.id, month, net_worth_cents, assets_cents, debts_cents }, { onConflict: "user_id,month" });

  if (error) return { error: error.message };
  return {};
}

// ── Accounts ─────────────────────────────────────────────────────────────────

export type AccountInput = {
  name: string;
  institution_name: string;
  mask: string;
  type: string;
  subtype: string;
  current_balance: string;
  available_balance: string;
};

const accountSchema = z.object({
  name: z.string().min(1).max(100),
  institution_name: z.string().max(100),
  mask: z.string().max(10),
  type: z.string().max(50),
  subtype: z.string().max(50),
  current_balance: z.string().regex(/^-?\d*\.?\d{0,2}$/),
  available_balance: z.string().regex(/^-?\d*\.?\d{0,2}$/),
});

export async function createAccount(input: AccountInput) {
  if (!accountSchema.safeParse(input).success) return { error: "Invalid input" };
  const { supabase, user } = await getUser();

  const { error } = await supabase.from("accounts").insert({
    user_id: user.id,
    name: input.name,
    institution_name: input.institution_name || null,
    mask: input.mask || null,
    type: input.type,
    subtype: input.subtype,
    current_balance_cents: Math.round(parseFloat(input.current_balance || "0") * 100),
    available_balance_cents: input.available_balance
      ? Math.round(parseFloat(input.available_balance) * 100)
      : null,
    is_manual: true,
  });

  if (error) return { error: error.message };
  revalidatePath("/app/accounts");
  return {};
}

export async function updateAccount(id: string, input: AccountInput) {
  if (!z.string().uuid().safeParse(id).success) return { error: "Invalid id" };
  if (!accountSchema.safeParse(input).success) return { error: "Invalid input" };
  const { supabase, user } = await getUser();

  const { error } = await supabase.from("accounts").update({
    name: input.name,
    institution_name: input.institution_name || null,
    mask: input.mask || null,
    type: input.type,
    subtype: input.subtype,
    current_balance_cents: Math.round(parseFloat(input.current_balance || "0") * 100),
    available_balance_cents: input.available_balance
      ? Math.round(parseFloat(input.available_balance) * 100)
      : null,
  }).eq("id", id).eq("user_id", user.id);

  if (error) return { error: error.message };
  revalidatePath("/app/accounts");
  return {};
}

export async function deleteAccount(id: string) {
  if (!z.string().uuid().safeParse(id).success) return { error: "Invalid id" };
  const { supabase, user } = await getUser();

  const { error } = await supabase.from("accounts").delete().eq("id", id).eq("user_id", user.id);
  if (error) return { error: error.message };
  revalidatePath("/app/accounts");
  return {};
}

// ── Categories ────────────────────────────────────────────────────────────────

export type CategoryInput = {
  name: string;
  icon: string;
  color: string;
  is_income?: boolean;
};

const categorySchema = z.object({
  name: z.string().min(1).max(50),
  icon: z.string().max(10),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/),
  is_income: z.boolean().optional(),
});

export async function createCategory(input: CategoryInput) {
  if (!categorySchema.safeParse(input).success) return { error: "Invalid input" };
  const { supabase, user } = await getUser();

  const { data: maxSort } = await supabase
    .from("categories")
    .select("sort_order")
    .eq("user_id", user.id)
    .order("sort_order", { ascending: false })
    .limit(1)
    .single();

  const { error } = await supabase.from("categories").insert({
    user_id: user.id,
    name: input.name,
    icon: input.icon,
    color: input.color,
    is_income: input.is_income ?? false,
    is_archived: false,
    sort_order: (maxSort?.sort_order ?? 0) + 1,
  });

  if (error) return { error: error.message };
  revalidatePath("/app/settings/categories");
  revalidatePath("/app/budget");
  revalidatePath("/app/transactions");
  return {};
}

export async function updateCategory(id: string, input: CategoryInput) {
  if (!z.string().uuid().safeParse(id).success) return { error: "Invalid id" };
  if (!categorySchema.safeParse(input).success) return { error: "Invalid input" };
  const { supabase, user } = await getUser();

  const { error } = await supabase.from("categories").update({
    name: input.name,
    icon: input.icon,
    color: input.color,
    is_income: input.is_income ?? false,
  }).eq("id", id).eq("user_id", user.id);

  if (error) return { error: error.message };
  revalidatePath("/app/settings/categories");
  revalidatePath("/app/budget");
  revalidatePath("/app/transactions");
  return {};
}

export async function archiveCategory(id: string, archive: boolean) {
  if (!z.string().uuid().safeParse(id).success) return { error: "Invalid id" };
  const { supabase, user } = await getUser();

  const { error } = await supabase.from("categories")
    .update({ is_archived: archive })
    .eq("id", id)
    .eq("user_id", user.id);

  if (error) return { error: error.message };
  revalidatePath("/app/settings/categories");
  revalidatePath("/app/budget");
  revalidatePath("/app/transactions");
  return {};
}
