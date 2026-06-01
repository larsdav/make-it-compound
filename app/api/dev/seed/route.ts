import { NextResponse } from "next/server";
import { getApiUser } from "@/lib/auth/api-user";
import { createAdminClient } from "@/lib/auth/admin";

// Dev-only seeding route. Gate on ENVIRONMENT (the same signal the rest of the
// app uses for dev-only behavior, e.g. MFA-disable in middleware) rather than
// NODE_ENV, so a preview deploy with NODE_ENV != "production" doesn't leave it
// live. 404 (not 403) so the route can't be confirmed to exist off-dev.
export async function GET() {
  if (process.env.ENVIRONMENT !== "development") {
    return new NextResponse(null, { status: 404 });
  }

  const user = await getApiUser();
  if (!user) {
    return NextResponse.json({ error: "Not authenticated" }, { status: 401 });
  }

  const admin = createAdminClient();
  const uid = user.id;

  // ── 1. Default categories ──────────────────────────────────────────────────
  const categoryDefs = [
    // Income
    { name: "Paycheck",        is_income: true,  icon: "💵", color: "#16a34a", sort_order: 0 },
    { name: "Other Income",    is_income: true,  icon: "💰", color: "#16a34a", sort_order: 1 },
    // Housing
    { name: "Rent / Mortgage", is_income: false, icon: "🏠", color: "#0891b2", sort_order: 10 },
    { name: "Utilities",       is_income: false, icon: "💡", color: "#0891b2", sort_order: 11 },
    { name: "Internet / Phone",is_income: false, icon: "📡", color: "#0891b2", sort_order: 12 },
    // Food
    { name: "Groceries",       is_income: false, icon: "🛒", color: "#d97706", sort_order: 20 },
    { name: "Restaurants",     is_income: false, icon: "🍔", color: "#d97706", sort_order: 21 },
    { name: "Coffee",          is_income: false, icon: "☕", color: "#d97706", sort_order: 22 },
    // Transport
    { name: "Gas",             is_income: false, icon: "⛽", color: "#7c3aed", sort_order: 30 },
    { name: "Car Payment",     is_income: false, icon: "🚗", color: "#7c3aed", sort_order: 31 },
    { name: "Rideshare",       is_income: false, icon: "🚕", color: "#7c3aed", sort_order: 32 },
    // Health
    { name: "Health Insurance",is_income: false, icon: "🏥", color: "#dc2626", sort_order: 40 },
    { name: "Pharmacy",        is_income: false, icon: "💊", color: "#dc2626", sort_order: 41 },
    // Shopping
    { name: "Shopping",        is_income: false, icon: "🛍️", color: "#db2777", sort_order: 50 },
    { name: "Amazon",          is_income: false, icon: "📦", color: "#db2777", sort_order: 51 },
    // Entertainment
    { name: "Streaming",       is_income: false, icon: "📺", color: "#0284c7", sort_order: 60 },
    { name: "Entertainment",   is_income: false, icon: "🎉", color: "#0284c7", sort_order: 61 },
    // Personal
    { name: "Gym",             is_income: false, icon: "💪", color: "#059669", sort_order: 70 },
    { name: "Personal Care",   is_income: false, icon: "✂️", color: "#059669", sort_order: 71 },
    // Savings / transfers
    { name: "Savings Transfer",is_income: false, icon: "🏦", color: "#475569", sort_order: 80 },
    { name: "Uncategorized",   is_income: false, icon: "❓", color: "#94a3b8", sort_order: 99 },
  ];

  const { data: cats, error: catErr } = await admin
    .from("categories")
    .insert(categoryDefs.map(c => ({ ...c, user_id: uid })))
    .select("id, name");
  if (catErr) return NextResponse.json({ error: catErr.message }, { status: 500 });

  const cat = Object.fromEntries((cats ?? []).map(c => [c.name, c.id]));

  // ── 2. Accounts ───────────────────────────────────────────────────────────
  const { data: accounts, error: accErr } = await admin
    .from("accounts")
    .insert([
      {
        user_id: uid, name: "Chase Checking", mask: "4821",
        type: "depository", subtype: "checking",
        institution_name: "Chase", current_balance_cents: 324782,
        available_balance_cents: 324782, is_manual: true,
      },
      {
        user_id: uid, name: "Chase Savings", mask: "9304",
        type: "depository", subtype: "savings",
        institution_name: "Chase", current_balance_cents: 1250000,
        available_balance_cents: 1250000, is_manual: true,
      },
      {
        user_id: uid, name: "Chase Freedom Visa", mask: "7712",
        type: "credit", subtype: "credit card",
        institution_name: "Chase", current_balance_cents: -184230,
        available_balance_cents: 315770, is_manual: true,
      },
    ])
    .select("id, name, subtype");
  if (accErr) return NextResponse.json({ error: accErr.message }, { status: 500 });

  const checking = accounts?.find(a => a.subtype === "checking")?.id ?? "";
  const savings  = accounts?.find(a => a.subtype === "savings")?.id ?? "";
  const credit   = accounts?.find(a => a.subtype === "credit card")?.id ?? "";

  // ── 3. Transactions (90 days) ─────────────────────────────────────────────
  const today = new Date();
  const txns = [];

  for (let daysAgo = 90; daysAgo >= 0; daysAgo--) {
    const d = new Date(today);
    d.setDate(d.getDate() - daysAgo);
    const date = d.toISOString().split("T")[0];
    const dom = d.getDate(); // day of month

    // Biweekly paycheck on the 1st and 15th
    if (dom === 1 || dom === 15) {
      txns.push({ user_id: uid, account_id: checking, category_id: cat["Paycheck"],
        date, amount_cents: -320000, name: "Direct Deposit - Employer", merchant_name: "Employer" });
    }
    // Rent on the 1st
    if (dom === 1) {
      txns.push({ user_id: uid, account_id: checking, category_id: cat["Rent / Mortgage"],
        date, amount_cents: 165000, name: "Rent Payment", merchant_name: "Property Management" });
      txns.push({ user_id: uid, account_id: checking, category_id: cat["Savings Transfer"],
        date, amount_cents: 50000, name: "Transfer to Savings", merchant_name: null });
    }
    // Monthly bills on the 5th
    if (dom === 5) {
      txns.push({ user_id: uid, account_id: checking, category_id: cat["Utilities"],
        date, amount_cents: 13400, name: "Electric Bill", merchant_name: "City Power" });
      txns.push({ user_id: uid, account_id: checking, category_id: cat["Internet / Phone"],
        date, amount_cents: 8999, name: "Internet Service", merchant_name: "Comcast" });
      txns.push({ user_id: uid, account_id: checking, category_id: cat["Health Insurance"],
        date, amount_cents: 24500, name: "Health Insurance Premium", merchant_name: "Blue Cross" });
    }
    // Car payment on the 10th
    if (dom === 10) {
      txns.push({ user_id: uid, account_id: checking, category_id: cat["Car Payment"],
        date, amount_cents: 42800, name: "Auto Loan Payment", merchant_name: "Toyota Financial" });
    }
    // Streaming on the 12th
    if (dom === 12) {
      txns.push({ user_id: uid, account_id: credit, category_id: cat["Streaming"],
        date, amount_cents: 1599, name: "Netflix", merchant_name: "Netflix" });
      txns.push({ user_id: uid, account_id: credit, category_id: cat["Streaming"],
        date, amount_cents: 1399, name: "Spotify", merchant_name: "Spotify" });
    }
    // Gym on the 3rd
    if (dom === 3) {
      txns.push({ user_id: uid, account_id: credit, category_id: cat["Gym"],
        date, amount_cents: 4900, name: "Planet Fitness", merchant_name: "Planet Fitness" });
    }
    // Weekly groceries (every ~7 days)
    if (daysAgo % 7 === 0) {
      const amt = 8500 + Math.floor(Math.random() * 4000);
      txns.push({ user_id: uid, account_id: credit, category_id: cat["Groceries"],
        date, amount_cents: amt, name: "Grocery Store", merchant_name: "Whole Foods Market" });
    }
    // Gas twice a month
    if (daysAgo % 14 === 3) {
      txns.push({ user_id: uid, account_id: credit, category_id: cat["Gas"],
        date, amount_cents: 5800 + Math.floor(Math.random() * 2000), name: "Shell Gas Station", merchant_name: "Shell" });
    }
    // Coffee a few times a week
    if (daysAgo % 3 === 0) {
      txns.push({ user_id: uid, account_id: credit, category_id: cat["Coffee"],
        date, amount_cents: 645 + Math.floor(Math.random() * 300), name: "Starbucks", merchant_name: "Starbucks" });
    }
    // Restaurants about twice a week
    if (daysAgo % 4 === 1) {
      const restaurants = ["Chipotle", "Chick-fil-A", "Local Bistro", "Pizza Place"];
      const r = restaurants[daysAgo % restaurants.length];
      txns.push({ user_id: uid, account_id: credit, category_id: cat["Restaurants"],
        date, amount_cents: 1800 + Math.floor(Math.random() * 4000), name: r, merchant_name: r });
    }
    // Amazon every couple weeks
    if (daysAgo % 13 === 0) {
      txns.push({ user_id: uid, account_id: credit, category_id: cat["Amazon"],
        date, amount_cents: 2900 + Math.floor(Math.random() * 8000), name: "Amazon.com", merchant_name: "Amazon" });
    }
    // Pharmacy occasionally
    if (daysAgo % 30 === 15) {
      txns.push({ user_id: uid, account_id: credit, category_id: cat["Pharmacy"],
        date, amount_cents: 2340, name: "CVS Pharmacy", merchant_name: "CVS" });
    }
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { error: txnErr } = await admin.from("transactions").insert(txns as any);
  if (txnErr) return NextResponse.json({ error: txnErr.message }, { status: 500 });

  // ── 4. Budgets for current month ──────────────────────────────────────────
  const monthStart = new Date(today.getFullYear(), today.getMonth(), 1)
    .toISOString().split("T")[0];

  const budgetDefs = [
    { name: "Rent / Mortgage",  amount_cents: 165000 },
    { name: "Groceries",        amount_cents: 60000  },
    { name: "Restaurants",      amount_cents: 30000  },
    { name: "Gas",              amount_cents: 20000  },
    { name: "Coffee",           amount_cents: 8000   },
    { name: "Utilities",        amount_cents: 15000  },
    { name: "Internet / Phone", amount_cents: 9000   },
    { name: "Streaming",        amount_cents: 5000   },
    { name: "Shopping",         amount_cents: 15000  },
    { name: "Amazon",           amount_cents: 10000  },
    { name: "Gym",              amount_cents: 5000   },
    { name: "Entertainment",    amount_cents: 10000  },
    { name: "Savings Transfer", amount_cents: 50000  },
  ];

  const budgets = budgetDefs
    .filter(b => cat[b.name])
    .map(b => ({ user_id: uid, category_id: cat[b.name], month: monthStart, amount_cents: b.amount_cents }));

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { error: budgetErr } = await admin.from("budgets").insert(budgets as any);
  if (budgetErr) return NextResponse.json({ error: budgetErr.message }, { status: 500 });

  // ── 5. Goals ──────────────────────────────────────────────────────────────
  const { error: goalErr } = await admin.from("goals").insert([
    {
      user_id: uid, account_id: savings,
      name: "Emergency Fund", type: "emergency_fund",
      target_amount_cents: 1800000, current_amount_cents: 1250000,
      target_date: new Date(today.getFullYear(), today.getMonth() + 6, 1).toISOString().split("T")[0]!,
      status: "active",
    },
    {
      user_id: uid, account_id: null,
      name: "Family Vacation", type: "sinking_fund",
      target_amount_cents: 500000, current_amount_cents: 85000,
      target_date: new Date(today.getFullYear() + 1, 5, 1).toISOString().split("T")[0]!,
      status: "active",
    },
  ]);
  if (goalErr) return NextResponse.json({ error: goalErr.message }, { status: 500 });

  // ── 6. Debts ──────────────────────────────────────────────────────────────
  const { error: debtErr } = await admin.from("debts").insert([
    {
      user_id: uid, account_id: credit,
      name: "Chase Freedom Visa", type: "credit_card",
      balance_cents: 184230, original_balance_cents: 350000,
      apr_basis_points: 2199, min_payment_cents: 3500,
      payoff_strategy: "avalanche",
    },
    {
      user_id: uid, account_id: null,
      name: "Student Loan", type: "student_loan",
      balance_cents: 1840000, original_balance_cents: 2500000,
      apr_basis_points: 525, min_payment_cents: 28700,
      payoff_strategy: "avalanche",
    },
  ]);
  if (debtErr) return NextResponse.json({ error: debtErr.message }, { status: 500 });

  return NextResponse.json({
    ok: true,
    seeded: {
      categories: cats?.length,
      accounts: accounts?.length,
      transactions: txns.length,
      budgets: budgets.length,
      goals: 2,
      debts: 2,
    },
  });
}
