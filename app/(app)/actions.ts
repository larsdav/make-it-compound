"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";

async function getUser() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  return { supabase, user };
}

// ── Profile ──────────────────────────────────────────────────────────────────

export async function updateProfile(input: {
  full_name: string;
  household_size: string;
  monthly_income: string;
}) {
  const { supabase, user } = await getUser();
  if (!user) return { error: "Not authenticated" };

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

export async function upsertBudgets(
  items: { category_id: string; month: string; amount_cents: number }[]
) {
  const { supabase, user } = await getUser();
  if (!user) return { error: "Not authenticated" };

  const rows = items.map(i => ({ ...i, user_id: user.id }));
  const { error } = await supabase
    .from("budgets")
    .upsert(rows, { onConflict: "user_id,category_id,month" });

  if (error) return { error: error.message };
  revalidatePath("/app/budget");
  return {};
}

export async function deleteBudget(id: string) {
  const { supabase, user } = await getUser();
  if (!user) return { error: "Not authenticated" };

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

export async function createGoal(input: GoalInput) {
  const { supabase, user } = await getUser();
  if (!user) return { error: "Not authenticated" };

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
  const { supabase, user } = await getUser();
  if (!user) return { error: "Not authenticated" };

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
  const { supabase, user } = await getUser();
  if (!user) return { error: "Not authenticated" };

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

export async function createDebt(input: DebtInput) {
  const { supabase, user } = await getUser();
  if (!user) return { error: "Not authenticated" };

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
  const { supabase, user } = await getUser();
  if (!user) return { error: "Not authenticated" };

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
  const { supabase, user } = await getUser();
  if (!user) return { error: "Not authenticated" };

  const { error } = await supabase.from("debts").delete().eq("id", id).eq("user_id", user.id);
  if (error) return { error: error.message };
  revalidatePath("/app/goals");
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

export async function createAccount(input: AccountInput) {
  const { supabase, user } = await getUser();
  if (!user) return { error: "Not authenticated" };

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
  const { supabase, user } = await getUser();
  if (!user) return { error: "Not authenticated" };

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
  const { supabase, user } = await getUser();
  if (!user) return { error: "Not authenticated" };

  const { error } = await supabase.from("accounts").delete().eq("id", id).eq("user_id", user.id);
  if (error) return { error: error.message };
  revalidatePath("/app/accounts");
  return {};
}
