"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { z } from "zod";
import { encryptNote, decryptNote, encryptAccountMask } from "@/lib/encryption";
import { auditAction } from "@/lib/audit";
import { detectUnauthorizedAccess } from "@/lib/anomaly";
import { toUserMessage } from "@/lib/errors";
import type { GoalType, DebtType, PayoffStrategy, AccountType, AccountSubtype, CategoryRuleMatchType, ProfileUpdate } from "@/supabase/types";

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

  if (error) return { error: toUserMessage(error) };
  void auditAction({ userId: user.id, action: "profile.update", resourceType: "profile", resourceId: user.id, success: true });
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

  if (error) return { error: toUserMessage(error) };
  revalidatePath("/app/budget");
  return {};
}

export async function copyLastMonthBudget(currentMonthStart: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(currentMonthStart)) return { error: "Invalid month" };
  const { supabase, user } = await getUser();

  const [year, mon] = currentMonthStart.split("-").map(Number) as [number, number];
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

  if (error) return { error: toUserMessage(error) };
  revalidatePath("/app/budget");
  return {};
}

export async function deleteBudget(id: string) {
  if (!z.string().uuid().safeParse(id).success) return { error: "Invalid id" };
  const { supabase, user } = await getUser();

  const { error } = await supabase.from("budgets").delete().eq("id", id).eq("user_id", user.id);
  if (error) return { error: toUserMessage(error) };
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
    type: input.type as GoalType,
    target_amount_cents: Math.round(parseFloat(input.target_amount || "0") * 100),
    current_amount_cents: Math.round(parseFloat(input.current_amount || "0") * 100),
    target_date: input.target_date || null,
    account_id: input.account_id || null,
    status: "active" as const,
  });

  if (error) return { error: toUserMessage(error) };
  revalidatePath("/app/goals");
  return {};
}

export async function updateGoal(id: string, input: GoalInput) {
  if (!z.string().uuid().safeParse(id).success) return { error: "Invalid id" };
  if (!goalSchema.safeParse(input).success) return { error: "Invalid input" };
  const { supabase, user } = await getUser();

  const { error } = await supabase.from("goals").update({
    name: input.name,
    type: input.type as GoalType,
    target_amount_cents: Math.round(parseFloat(input.target_amount || "0") * 100),
    current_amount_cents: Math.round(parseFloat(input.current_amount || "0") * 100),
    target_date: input.target_date || null,
    account_id: input.account_id || null,
  }).eq("id", id).eq("user_id", user.id);

  if (error) return { error: toUserMessage(error) };
  revalidatePath("/app/goals");
  return {};
}

export async function deleteGoal(id: string) {
  if (!z.string().uuid().safeParse(id).success) return { error: "Invalid id" };
  const { supabase, user } = await getUser();

  const { error } = await supabase.from("goals").delete().eq("id", id).eq("user_id", user.id);
  if (error) return { error: toUserMessage(error) };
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
    type: input.type as DebtType,
    balance_cents: Math.round(parseFloat(input.balance || "0") * 100),
    original_balance_cents: Math.round(parseFloat(input.original_balance || "0") * 100),
    apr_basis_points: Math.round(parseFloat(input.apr || "0") * 100),
    min_payment_cents: Math.round(parseFloat(input.min_payment || "0") * 100),
    payoff_strategy: (input.payoff_strategy || "avalanche") as PayoffStrategy,
    account_id: input.account_id || null,
  });

  if (error) return { error: toUserMessage(error) };
  revalidatePath("/app/goals");
  return {};
}

export async function updateDebt(id: string, input: DebtInput) {
  if (!z.string().uuid().safeParse(id).success) return { error: "Invalid id" };
  if (!debtSchema.safeParse(input).success) return { error: "Invalid input" };
  const { supabase, user } = await getUser();

  const { error } = await supabase.from("debts").update({
    name: input.name,
    type: input.type as DebtType,
    balance_cents: Math.round(parseFloat(input.balance || "0") * 100),
    original_balance_cents: Math.round(parseFloat(input.original_balance || "0") * 100),
    apr_basis_points: Math.round(parseFloat(input.apr || "0") * 100),
    min_payment_cents: Math.round(parseFloat(input.min_payment || "0") * 100),
    payoff_strategy: (input.payoff_strategy || "avalanche") as PayoffStrategy,
    account_id: input.account_id || null,
  }).eq("id", id).eq("user_id", user.id);

  if (error) return { error: toUserMessage(error) };
  revalidatePath("/app/goals");
  return {};
}

export async function deleteDebt(id: string) {
  if (!z.string().uuid().safeParse(id).success) return { error: "Invalid id" };
  const { supabase, user } = await getUser();

  const { error } = await supabase.from("debts").delete().eq("id", id).eq("user_id", user.id);
  if (error) return { error: toUserMessage(error) };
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

  if (error) return { error: toUserMessage(error) };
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

  if (error) return { error: toUserMessage(error) };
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

  if (error) return { error: toUserMessage(error) };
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
    mask: input.mask ? encryptAccountMask(input.mask) : null,
    type: input.type as AccountType,
    subtype: input.subtype as AccountSubtype,
    current_balance_cents: Math.round(parseFloat(input.current_balance || "0") * 100),
    available_balance_cents: input.available_balance
      ? Math.round(parseFloat(input.available_balance) * 100)
      : null,
    is_manual: true,
  });

  if (error) return { error: toUserMessage(error) };
  void auditAction({ userId: user.id, action: "account.create", resourceType: "account", success: true });
  revalidatePath("/app/accounts");
  return {};
}

export async function updateAccount(id: string, input: AccountInput) {
  if (!z.string().uuid().safeParse(id).success) return { error: "Invalid id" };
  if (!accountSchema.safeParse(input).success) return { error: "Invalid input" };
  const { supabase, user } = await getUser();

  const { error, count } = await supabase.from("accounts").update({
    name: input.name,
    institution_name: input.institution_name || null,
    mask: input.mask ? encryptAccountMask(input.mask) : null,
    type: input.type as AccountType,
    subtype: input.subtype as AccountSubtype,
    current_balance_cents: Math.round(parseFloat(input.current_balance || "0") * 100),
    available_balance_cents: input.available_balance
      ? Math.round(parseFloat(input.available_balance) * 100)
      : null,
  }, { count: "exact" }).eq("id", id).eq("user_id", user.id);

  if (error) return { error: toUserMessage(error) };
  if (count === 0) {
    void detectUnauthorizedAccess({ requestingUserId: user.id, targetResourceId: id, resourceType: "account" });
    return { error: "Account not found." };
  }
  void auditAction({ userId: user.id, action: "account.update", resourceType: "account", resourceId: id, success: true });
  revalidatePath("/app/accounts");
  return {};
}

export async function deleteAccount(id: string) {
  if (!z.string().uuid().safeParse(id).success) return { error: "Invalid id" };
  const { supabase, user } = await getUser();

  const { error, count } = await supabase.from("accounts").delete({ count: "exact" }).eq("id", id).eq("user_id", user.id);
  if (error) {
    void auditAction({ userId: user.id, action: "account.delete", resourceType: "account", resourceId: id, success: false });
    return { error: toUserMessage(error) };
  }
  if (count === 0) {
    void detectUnauthorizedAccess({ requestingUserId: user.id, targetResourceId: id, resourceType: "account" });
    return { error: "Account not found." };
  }
  void auditAction({ userId: user.id, action: "account.delete", resourceType: "account", resourceId: id, success: true });
  revalidatePath("/app/accounts");
  return {};
}

// ── Categories ────────────────────────────────────────────────────────────────

export type CategoryInput = {
  name: string;
  icon: string | null;
  color: string | null;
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

  if (error) return { error: toUserMessage(error) };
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

  if (error) return { error: toUserMessage(error) };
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

  if (error) return { error: toUserMessage(error) };
  revalidatePath("/app/settings/categories");
  revalidatePath("/app/budget");
  revalidatePath("/app/transactions");
  return {};
}

// ── Transactions (manual entry + bulk) ───────────────────────────────────────

export type TransactionInput = {
  date: string;
  name: string;
  amount: string;
  category_id: string;
  account_id: string;
  notes: string;
  is_income: boolean;
};

const transactionInputSchema = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  name: z.string().min(1).max(200),
  amount: z.string().regex(/^\d*\.?\d{0,2}$/),
  category_id: z.string(),
  account_id: z.string(),
  notes: z.string().max(500),
  is_income: z.boolean(),
});

export async function createTransaction(input: TransactionInput) {
  if (!transactionInputSchema.safeParse(input).success) return { error: "Invalid input" };
  const { supabase, user } = await getUser();

  // transactions.account_id is NOT NULL in the schema — without this guard the
  // insert silently fails with a Postgres UUID-syntax error, the user sees a
  // toast that may scroll off, and the new transaction never appears. Surface
  // a clear message instead.
  if (!input.account_id || !z.string().uuid().safeParse(input.account_id).success) {
    return { error: "Pick an account before saving the transaction." };
  }

  // Positive amount_cents = expense, negative = income (Plaid convention)
  const amountCents = Math.round(parseFloat(input.amount || "0") * 100);
  const finalAmount = input.is_income ? -amountCents : amountCents;

  const { error } = await supabase.from("transactions").insert({
    user_id: user.id,
    date: input.date,
    name: input.name,
    merchant_name: input.name,
    amount_cents: finalAmount,
    category_id: input.category_id || null,
    account_id: input.account_id,
    notes: input.notes || null,
    pending: false,
    is_manual: true,
  });

  if (error) return { error: toUserMessage(error) };
  void auditAction({ userId: user.id, action: "transaction.create", resourceType: "transaction", success: true });
  revalidatePath("/app/transactions");
  revalidatePath("/app/budget");
  revalidatePath("/app");
  return {};
}

export async function deleteTransaction(id: string) {
  if (!z.string().uuid().safeParse(id).success) return { error: "Invalid id" };
  const { supabase, user } = await getUser();

  const { error, count } = await supabase
    .from("transactions")
    .delete({ count: "exact" })
    .eq("id", id)
    .eq("user_id", user.id)
    .eq("is_manual", true); // safety: only allow deleting manually-created transactions

  if (error) return { error: toUserMessage(error) };
  if (count === 0) {
    void detectUnauthorizedAccess({ requestingUserId: user.id, targetResourceId: id, resourceType: "transaction" });
    return { error: "Transaction not found." };
  }
  void auditAction({ userId: user.id, action: "transaction.delete", resourceType: "transaction", resourceId: id, success: true });
  revalidatePath("/app/transactions");
  revalidatePath("/app/budget");
  revalidatePath("/app");
  return {};
}

export async function bulkUpdateTransactionCategory(ids: string[], category_id: string | null) {
  if (!z.array(z.string().uuid()).min(1).safeParse(ids).success) return { error: "Invalid ids" };
  if (category_id !== null && !z.string().uuid().safeParse(category_id).success) return { error: "Invalid category" };
  const { supabase, user } = await getUser();

  const { error } = await supabase
    .from("transactions")
    .update({ category_id })
    .in("id", ids)
    .eq("user_id", user.id);

  if (error) return { error: toUserMessage(error) };
  void auditAction({ userId: user.id, action: "transaction.bulk_update", resourceType: "transaction", success: true, metadata: { count: ids.length } });
  revalidatePath("/app/transactions");
  revalidatePath("/app/budget");
  revalidatePath("/app");
  return {};
}

export async function bulkDeleteTransactions(ids: string[]) {
  if (!z.array(z.string().uuid()).min(1).safeParse(ids).success) return { error: "Invalid ids" };
  const { supabase, user } = await getUser();

  const { error } = await supabase
    .from("transactions")
    .delete()
    .in("id", ids)
    .eq("user_id", user.id)
    .eq("is_manual", true);

  if (error) return { error: toUserMessage(error) };
  void auditAction({ userId: user.id, action: "transaction.delete", resourceType: "transaction", success: true, metadata: { count: ids.length } });
  revalidatePath("/app/transactions");
  revalidatePath("/app/budget");
  revalidatePath("/app");
  return {};
}

// ── Coaching Notes (admin only) ───────────────────────────────────────────────

export async function updateCoachingNotes(clientId: string, notes: string) {
  if (!z.string().uuid().safeParse(clientId).success) return { error: "Invalid id" };
  if (!z.string().max(10000).safeParse(notes).success) return { error: "Notes too long" };

  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/auth/sign-in");

  const { data: profile } = await supabase.from("profiles").select("role").eq("id", user.id).single();
  if (profile?.role !== "admin") return { error: "Unauthorized" };

  const stored = notes ? encryptNote(notes) : null;

  const { error } = await supabase
    .from("profiles")
    .update({ coaching_notes: stored })
    .eq("id", clientId);

  if (error) return { error: toUserMessage(error) };
  revalidatePath(`/admin/clients/${clientId}`);
  return {};
}

// ── Summary Email ─────────────────────────────────────────────────────────────

export async function sendSummaryEmail(clientId: string) {
  if (!z.string().uuid().safeParse(clientId).success) return { error: "Invalid id" };

  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/auth/sign-in");

  const { data: adminProfile } = await supabase
    .from("profiles")
    .select("role")
    .eq("id", user.id)
    .single();
  if (adminProfile?.role !== "admin") return { error: "Unauthorized" };

  const resendKey = process.env.RESEND_API_KEY;
  if (!resendKey) return { error: "Email service not configured (RESEND_API_KEY missing)" };

  const now = new Date();
  const monthStart = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-01`;
  const monthEnd = new Date(now.getFullYear(), now.getMonth() + 1, 0).toISOString().split("T")[0]!;
  const monthLabel = now.toLocaleDateString("en-US", { month: "long", year: "numeric" });

  const adminClient = createAdminClient();
  const [
    { data: clientProfile },
    { data: accounts },
    { data: spendTxns },
    { data: incomeTxns },
    { data: budgets },
    { data: goals },
    { data: clientUser },
  ] = await Promise.all([
    supabase.from("profiles").select("full_name").eq("id", clientId).single(),
    supabase.from("accounts").select("type, current_balance_cents").eq("user_id", clientId),
    supabase.from("transactions").select("amount_cents, category_id, categories(name)").eq("user_id", clientId).gte("date", monthStart).lte("date", monthEnd).gt("amount_cents", 0) as unknown as Promise<{ data: { amount_cents: number; category_id: string | null; categories: { name: string } | { name: string }[] | null }[] | null; error: unknown }>,
    supabase.from("transactions").select("amount_cents").eq("user_id", clientId).gte("date", monthStart).lte("date", monthEnd).lt("amount_cents", 0),
    supabase.from("budgets").select("amount_cents").eq("user_id", clientId).eq("month", monthStart),
    supabase.from("goals").select("name, target_amount_cents, current_amount_cents").eq("user_id", clientId).eq("status", "active").limit(3),
    adminClient.auth.admin.getUserById(clientId).catch(() => ({ data: null })),
  ]);

  const clientEmail = (clientUser as { user?: { email?: string } } | null)?.user?.email;
  if (!clientEmail) return { error: "Could not find client email" };

  const fmt = (c: number) => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(c / 100);

  const totalAssets = (accounts ?? []).filter(a => a.type === "depository" || a.type === "investment").reduce((s, a) => s + a.current_balance_cents, 0);
  const totalDebt = (accounts ?? []).filter(a => a.type === "credit" || a.type === "loan").reduce((s, a) => s + Math.abs(a.current_balance_cents), 0);
  const netWorth = totalAssets - totalDebt;
  const totalSpent = (spendTxns ?? []).reduce((s, t) => s + t.amount_cents, 0);
  const totalIncome = (incomeTxns ?? []).reduce((s, t) => s + Math.abs(t.amount_cents), 0);
  const totalBudgeted = (budgets ?? []).reduce((s, b) => s + b.amount_cents, 0);

  // Top 3 spending categories
  const catSpend: Record<string, { name: string; total: number }> = {};
  for (const t of spendTxns ?? []) {
    const cat = (Array.isArray(t.categories) ? t.categories[0] : t.categories) as { name: string } | null | undefined;
    if (!cat || !t.category_id) continue;
    catSpend[t.category_id] = { name: cat.name, total: (catSpend[t.category_id]?.total ?? 0) + t.amount_cents };
  }
  const topCats = Object.values(catSpend).sort((a, b) => b.total - a.total).slice(0, 3);

  const firstName = clientProfile?.full_name?.split(" ")[0] ?? "there";
  const budgetStatus = totalBudgeted > 0
    ? totalSpent <= totalBudgeted
      ? `✅ On track — ${fmt(totalBudgeted - totalSpent)} remaining of your ${fmt(totalBudgeted)} budget.`
      : `⚠️ Over budget by ${fmt(totalSpent - totalBudgeted)} this month.`
    : "No budget set for this month.";

  const html = `<!DOCTYPE html>
<html>
<body style="font-family: -apple-system, sans-serif; max-width: 560px; margin: 0 auto; padding: 24px; color: #1a1a18;">
  <div style="background: #085041; border-radius: 16px; padding: 28px; margin-bottom: 24px; color: white;">
    <p style="margin: 0 0 4px; font-size: 11px; text-transform: uppercase; letter-spacing: 0.1em; color: rgba(255,255,255,0.6);">Make It Compound · ${monthLabel}</p>
    <p style="margin: 0 0 8px; font-size: 14px; color: rgba(255,255,255,0.8);">Hi ${firstName},</p>
    <h1 style="margin: 0; font-size: 28px; font-weight: 700;">Net Worth: ${fmt(netWorth)}</h1>
    <div style="display: flex; gap: 24px; margin-top: 16px; font-size: 13px;">
      <span style="color: rgba(255,255,255,0.7);">Assets: <strong style="color:white">${fmt(totalAssets)}</strong></span>
      <span style="color: rgba(255,255,255,0.7);">Debt: <strong style="color:white">${fmt(totalDebt)}</strong></span>
    </div>
  </div>

  <div style="background: #f9f8f4; border-radius: 12px; padding: 20px; margin-bottom: 16px;">
    <p style="margin: 0 0 12px; font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.1em; color: #6b7280;">Budget · ${monthLabel}</p>
    <p style="margin: 0 0 8px; font-size: 14px;">${budgetStatus}</p>
    <p style="margin: 0; font-size: 13px; color: #6b7280;">Income received: <strong style="color: #085041">${fmt(totalIncome)}</strong> · Spent: <strong>${fmt(totalSpent)}</strong></p>
  </div>

  ${topCats.length > 0 ? `
  <div style="background: #f9f8f4; border-radius: 12px; padding: 20px; margin-bottom: 16px;">
    <p style="margin: 0 0 12px; font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.1em; color: #6b7280;">Top spending</p>
    ${topCats.map(c => `<p style="margin: 0 0 6px; font-size: 14px; display: flex; justify-content: space-between;"><span>${c.name}</span><strong>${fmt(c.total)}</strong></p>`).join("")}
  </div>` : ""}

  ${(goals ?? []).length > 0 ? `
  <div style="background: #f9f8f4; border-radius: 12px; padding: 20px; margin-bottom: 24px;">
    <p style="margin: 0 0 12px; font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.1em; color: #6b7280;">Goals</p>
    ${(goals ?? []).map(g => {
      const pct = g.target_amount_cents > 0 ? Math.min(Math.round((g.current_amount_cents / g.target_amount_cents) * 100), 100) : 0;
      return `<p style="margin: 0 0 6px; font-size: 14px;">${g.name}: <strong>${fmt(g.current_amount_cents)}</strong> / ${fmt(g.target_amount_cents)} <span style="color: #6b7280">(${pct}%)</span></p>`;
    }).join("")}
  </div>` : ""}

  <div style="text-align: center; margin-top: 24px;">
    <a href="${process.env.NEXT_PUBLIC_SITE_URL ?? "https://makeitcompound.com"}/app" style="background: #085041; color: white; text-decoration: none; padding: 12px 28px; border-radius: 12px; font-weight: 600; font-size: 14px; display: inline-block;">View your portal →</a>
  </div>
  <p style="text-align: center; font-size: 11px; color: #9ca3af; margin-top: 20px;">Make It Compound · Financial Coaching</p>
</body>
</html>`;

  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { "Authorization": `Bearer ${resendKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      from: "Make It Compound <noreply@makeitcompound.com>",
      to: [clientEmail],
      subject: `Your ${monthLabel} financial summary`,
      html,
    }),
  });

  if (!response.ok) {
    const err = await response.text();
    return { error: `Email send failed: ${err}` };
  }

  await supabase.from("audit_log").insert({
    user_id: user.id,
    action: "admin_send_summary_email",
    target_user_id: clientId,
    metadata: { month: monthLabel },
  });

  return {};
}

// ── Category Rules ────────────────────────────────────────────────────────────

export type RuleInput = {
  pattern: string;
  match_type: string;
  category_id: string;
};

const ruleSchema = z.object({
  pattern: z.string().min(1).max(200),
  match_type: z.enum(["contains", "startsWith", "exact"]),
  category_id: z.string().uuid(),
});

export async function createCategoryRule(input: RuleInput) {
  if (!ruleSchema.safeParse(input).success) return { error: "Invalid input" };
  const { supabase, user } = await getUser();

  const { error } = await supabase.from("category_rules").insert({
    user_id: user.id,
    pattern: input.pattern,
    match_type: input.match_type as CategoryRuleMatchType,
    category_id: input.category_id,
  });

  if (error) return { error: toUserMessage(error) };
  revalidatePath("/app/settings/rules");
  return {};
}

export async function deleteCategoryRule(id: string) {
  if (!z.string().uuid().safeParse(id).success) return { error: "Invalid id" };
  const { supabase, user } = await getUser();

  const { error } = await supabase.from("category_rules").delete().eq("id", id).eq("user_id", user.id);
  if (error) return { error: toUserMessage(error) };
  revalidatePath("/app/settings/rules");
  return {};
}

export async function applyCategorizationRules() {
  const { supabase, user } = await getUser();

  const [{ data: rules }, { data: uncategorized }] = await Promise.all([
    supabase.from("category_rules").select("id, pattern, match_type, category_id").eq("user_id", user.id),
    supabase.from("transactions")
      .select("id, name, merchant_name")
      .eq("user_id", user.id)
      .is("category_id", null),
  ]);

  if (!rules?.length || !uncategorized?.length) return { applied: 0 };

  const updates: { id: string; category_id: string }[] = [];
  for (const txn of uncategorized) {
    const label = (txn.merchant_name || txn.name || "").toLowerCase();
    for (const rule of rules) {
      const pattern = rule.pattern.toLowerCase();
      const matches =
        rule.match_type === "exact" ? label === pattern :
        rule.match_type === "startsWith" ? label.startsWith(pattern) :
        label.includes(pattern);
      if (matches) {
        updates.push({ id: txn.id, category_id: rule.category_id });
        break;
      }
    }
  }

  // Batch updates: group by category_id so we do one UPDATE per distinct category
  // instead of one UPDATE per transaction (K queries instead of N).
  const byCat = new Map<string, string[]>();
  for (const u of updates) {
    const ids = byCat.get(u.category_id) ?? [];
    ids.push(u.id);
    byCat.set(u.category_id, ids);
  }
  for (const [category_id, ids] of byCat) {
    const { error } = await supabase
      .from("transactions")
      .update({ category_id })
      .in("id", ids)
      .eq("user_id", user.id);
    if (error) return { error: toUserMessage(error), applied: 0 };
  }

  if (updates.length > 0) {
    revalidatePath("/app/transactions");
    revalidatePath("/app/budget");
    revalidatePath("/app");
  }
  return { applied: updates.length };
}

// ── Budget Rollover ───────────────────────────────────────────────────────────

export async function toggleBudgetRollover(budgetId: string, rollover: boolean) {
  if (!z.string().uuid().safeParse(budgetId).success) return { error: "Invalid id" };
  const { supabase, user } = await getUser();

  const { error } = await supabase.from("budgets")
    .update({ rollover })
    .eq("id", budgetId).eq("user_id", user.id);

  if (error) return { error: toUserMessage(error) };
  revalidatePath("/app/budget");
  return {};
}

// ── Split Transactions ────────────────────────────────────────────────────────

export type SplitInput = { category_id: string | null; amount: string; note: string };

const splitSchema = z.object({
  category_id: z.string().uuid().nullable(),
  amount: z.string().regex(/^\d*\.?\d{0,2}$/),
  note: z.string().max(200),
});

export async function splitTransaction(transactionId: string, splits: SplitInput[]) {
  if (!z.string().uuid().safeParse(transactionId).success) return { error: "Invalid id" };
  if (!z.array(splitSchema).min(2).safeParse(splits).success) return { error: "Invalid splits" };

  const { supabase, user } = await getUser();

  // Verify the transaction belongs to this user
  const { data: txn } = await supabase
    .from("transactions").select("amount_cents").eq("id", transactionId).eq("user_id", user.id).single();
  if (!txn) return { error: "Transaction not found" };

  // Delete existing splits then insert new ones
  await supabase.from("transaction_splits").delete().eq("transaction_id", transactionId);

  const rows = splits.map(s => ({
    transaction_id: transactionId,
    user_id: user.id,
    category_id: s.category_id || null,
    amount_cents: Math.round(parseFloat(s.amount || "0") * 100) * (txn.amount_cents < 0 ? -1 : 1),
    note: s.note || null,
  }));

  const { error } = await supabase.from("transaction_splits").insert(rows);
  if (error) return { error: toUserMessage(error) };

  // Mark transaction as split by nulling its category (splits carry the categories)
  const { error: markError } = await supabase.from("transactions").update({ category_id: null }).eq("id", transactionId).eq("user_id", user.id);
  if (markError) return { error: markError.message };

  revalidatePath("/app/transactions");
  revalidatePath("/app/budget");
  return {};
}

export async function unsplitTransaction(transactionId: string) {
  if (!z.string().uuid().safeParse(transactionId).success) return { error: "Invalid id" };
  const { supabase, user } = await getUser();

  const { error } = await supabase.from("transaction_splits")
    .delete().eq("transaction_id", transactionId).eq("user_id", user.id);

  if (error) return { error: toUserMessage(error) };
  revalidatePath("/app/transactions");
  return {};
}

// ── CSV Import ────────────────────────────────────────────────────────────────

export type CsvRow = { date: string; name: string; amount: string; is_income: boolean; account_id: string; category_id?: string };

export async function importTransactions(rows: CsvRow[]) {
  if (!z.array(z.object({
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    name: z.string().min(1).max(200),
    amount: z.string().regex(/^\d*\.?\d{0,2}$/),
    is_income: z.boolean(),
    account_id: z.string().uuid(),
    category_id: z.string().uuid().optional(),
  })).min(1).max(500).safeParse(rows).success === false) return { error: "Invalid import data" };

  const { supabase, user } = await getUser();

  // Fetch category rules to auto-categorize
  const { data: rules } = await supabase.from("category_rules").select("id, pattern, match_type, category_id").eq("user_id", user.id);

  function matchRule(name: string): string | null {
    if (!rules?.length) return null;
    const label = name.toLowerCase();
    for (const rule of rules) {
      const p = rule.pattern.toLowerCase();
      const m = rule.match_type === "exact" ? label === p : rule.match_type === "startsWith" ? label.startsWith(p) : label.includes(p);
      if (m) return rule.category_id;
    }
    return null;
  }

  const inserts = rows.map(r => {
    const amountCents = Math.round(parseFloat(r.amount || "0") * 100);
    return {
      user_id: user.id,
      account_id: r.account_id,
      date: r.date,
      name: r.name,
      merchant_name: r.name,
      amount_cents: r.is_income ? -amountCents : amountCents,
      category_id: r.category_id || matchRule(r.name) || null,
      pending: false,
      is_manual: true,
    };
  });

  const { error } = await supabase.from("transactions").insert(inserts);
  if (error) return { error: toUserMessage(error) };

  revalidatePath("/app/transactions");
  revalidatePath("/app/budget");
  revalidatePath("/app");
  return { imported: inserts.length };
}

// ── Admin: client management ──────────────────────────────────────────────────

async function requireAdmin() {
  const { supabase, user } = await getUser();
  const { data: profile } = await supabase.from("profiles").select("role").eq("id", user.id).single();
  if (profile?.role !== "admin") throw new Error("Forbidden");
  return { supabase, user };
}

const adminClientSchema = z.object({
  full_name: z.string().max(100).optional(),
  status: z.enum(["active", "invited", "paused"]).optional(),
  household_size: z.coerce.number().int().min(1).max(20).nullable().optional(),
  monthly_income_cents: z.coerce.number().int().min(0).max(100_000_00).nullable().optional(),
});

export async function adminUpdateClient(
  clientId: string,
  input: {
    full_name?: string;
    status?: "active" | "invited" | "paused";
    household_size?: number | null;
    monthly_income_cents?: number | null;
  }
) {
  if (!z.string().uuid().safeParse(clientId).success) return { error: "Invalid client id" };
  const parsed = adminClientSchema.safeParse(input);
  if (!parsed.success) return { error: "Invalid input" };

  const { user: adminUser } = await requireAdmin();
  const admin = createAdminClient();

  const update: Record<string, unknown> = {};
  if (input.full_name !== undefined) update.full_name = input.full_name || null;
  if (input.status !== undefined) update.status = input.status;
  if (input.household_size !== undefined) update.household_size = input.household_size;
  if (input.monthly_income_cents !== undefined) update.monthly_income_cents = input.monthly_income_cents;

  const { error } = await admin.from("profiles").update(update as ProfileUpdate).eq("id", clientId);
  if (error) return { error: toUserMessage(error) };

  void auditAction({ userId: adminUser.id, action: "admin.update_client", resourceType: "user", resourceId: clientId, success: true });
  revalidatePath(`/admin/clients/${clientId}`);
  revalidatePath("/admin");
  return {};
}

export async function adminDeleteClient(clientId: string) {
  if (!z.string().uuid().safeParse(clientId).success) return { error: "Invalid client id" };

  const { user: adminUser } = await requireAdmin();
  const admin = createAdminClient();

  void auditAction({ userId: adminUser.id, action: "admin.delete_client", resourceType: "user", resourceId: clientId, success: false, metadata: { stage: "initiated" } });

  // Revoke all active sessions before deletion so any open tabs are
  // immediately signed out. signOut with scope "others" on the admin client
  // invalidates every refresh token for the user.
  await admin.auth.admin.signOut(clientId, "others");

  // Delete the auth user — cascades to profiles and all related data via FK on delete cascade
  const { error } = await admin.auth.admin.deleteUser(clientId);
  if (error) {
    void auditAction({ userId: adminUser.id, action: "admin.delete_client", resourceType: "user", resourceId: clientId, success: false, metadata: { error: "deleteUser failed" } });
    return { error: toUserMessage(error) };
  }

  void auditAction({ userId: adminUser.id, action: "admin.delete_client", resourceType: "user", resourceId: clientId, success: true });
  revalidatePath("/admin");
  return {};
}
