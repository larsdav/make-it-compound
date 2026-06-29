/**
 * Demo data seeder — provisions a realistic coach "book of business" in DEV so
 * the live /coach dashboard + /coach/clients/[id] views are fully populated for
 * a sales demo (e.g. to a financial planner).
 *
 * What it creates:
 *   • One demo COACH as a real Supabase auth user (so you can log in) with an
 *     approved coach_profile + active Growth coach_subscription.
 *   • Four demo CLIENTS (D1 profiles only — no auth needed; the coach views them
 *     read-only) each with: an active Plaid item + accounts, a full category
 *     set, ~6 months of categorized transactions, a current-month budget,
 *     savings goals, debts, net-worth snapshots, a budget-health score, and a
 *     meeting cadence. The four are deliberately varied so every dashboard
 *     signal lights up:
 *       - Sarah Henderson  — healthy, 25% savings rate, goals on track
 *       - Marcus Bell      — OVER budget this month, carrying card debt
 *       - Priya Nair       — bank needs re-auth (needs-attention chip)
 *       - Diego Garcia     — inactive 45 days (inactive-30+ chip, nudge-able)
 *
 * Targets the DEV environment ONLY (compound-*-dev D1 + the dev Supabase
 * project). Idempotent: re-running upserts the same deterministic rows.
 *
 * Usage:
 *   npm run seed:demo                 # seed everything + print a login link
 *   npm run seed:demo -- --clean      # remove all demo rows
 *   DEMO_COACH_EMAIL=me@x.com npm run seed:demo   # override coach email
 *
 * Requires (read from .env.local):
 *   NEXT_PUBLIC_SUPABASE_URL          dev project URL
 *   SUPABASE_SERVICE_ROLE_KEY         dev service-role key
 * And a wrangler login with access to the compound-*-dev D1 databases.
 */

import { execSync } from "child_process";
import { createHash } from "node:crypto";
import fs from "fs";
import os from "os";
import path from "path";
import { config as loadEnv } from "dotenv";
import { createClient } from "@supabase/supabase-js";

// ── env ──────────────────────────────────────────────────────────────────────
loadEnv({ path: path.join(process.cwd(), ".env.local") });

const args = process.argv.slice(2);
const CLEAN = args.includes("--clean");
// Review mode (2026-06-18): provisions two PASSWORD auth users — a consumer
// with a full dataset (for the Play "App access" reviewer login + the Maestro
// screenshot flows, which log in by password since magic link can't be
// automated) and a coach connected to them. Distinct from the sales demo above.
const REVIEW = args.includes("--review");
// Target the PROD environment instead of dev (plain D1 names, no --env dev).
// Supabase URL + service key must be provided via process.env (the prod
// service-role key is never committed) — they override the .env.local values
// since dotenv does not overwrite already-set process.env.
const PROD = args.includes("--prod");

const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL;
const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
const COACH_EMAIL = process.env.DEMO_COACH_EMAIL ?? "demo.coach@makeitcompound.com";
const BASE_URL = process.env.DEMO_BASE_URL ?? "https://dev.makeitcompound.com";

// Review-account config (used only with --review).
const REVIEW_CONSUMER_EMAIL = process.env.REVIEW_CONSUMER_EMAIL ?? "review-consumer@makeitcompound.com";
const REVIEW_COACH_EMAIL = process.env.REVIEW_COACH_EMAIL ?? "review-coach@makeitcompound.com";
// Fresh, un-onboarded consumer for the onboarding-screenshot flow (shots 7–8).
const REVIEW_ONBOARD_EMAIL = process.env.REVIEW_ONBOARD_EMAIL ?? "review-onboard@makeitcompound.com";
const REVIEW_PASSWORD = process.env.REVIEW_PASSWORD ?? "";
const REVIEW_CONSUMER_NAME = "Sarah Henderson"; // matches CLIENT_NAME in .maestro/screenshots-coach.yaml
const REVIEW_CLIENT_KEY = "review"; // child-row id prefix (demo-review-*) — isolated from the sales-demo rows

if (!SUPABASE_URL || !SERVICE_KEY) {
  console.error(
    "Missing NEXT_PUBLIC_SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY.\n" +
    "These must be present in .env.local (the dev Supabase project)."
  );
  process.exit(1);
}

// Service-role admin client factory — the indirection gives us a concrete
// instance type (ReturnType) to annotate helpers with, since
// `ReturnType<typeof createClient>` resolves to the unparameterized default.
function createAdmin() {
  return createClient(SUPABASE_URL!, SERVICE_KEY!, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
}
type AdminClient = ReturnType<typeof createAdmin>;

// D1 database names. Prod uses the plain name; dev appends -dev (CLAUDE.md DB rules).
const DB_CORE = PROD ? "compound-core" : "compound-core-dev";
const DB_LEDGER = PROD ? "compound-ledger" : "compound-ledger-dev";
const DB_SESSIONS = PROD ? "compound-sessions" : "compound-sessions-dev";

// ── wrangler helpers ───────────────────────────────────────────────────────--
// NOTE: we shell out via execSync (not execFileSync of `npx`). On Windows the
// nested npx→node→wrangler spawn under execFileSync intermittently triggers a
// libuv "UV_HANDLE_CLOSING" assertion crash; the shell form is stable.
function runD1File(db: string, sqlPath: string) {
  const cmd = `npx wrangler d1 execute ${db} --remote ${PROD ? "" : "--env dev"} --file "${sqlPath}" --yes`;
  try {
    execSync(cmd, { stdio: "pipe", maxBuffer: 64 * 1024 * 1024 });
  } catch (e: unknown) {
    const err = e as { stderr?: Buffer; stdout?: Buffer };
    throw new Error(
      `D1 execute failed on ${db}:\n${err.stderr?.toString() ?? ""}\n${err.stdout?.toString() ?? ""}`
    );
  }
}

let TMP_DIR: string;
function execSql(db: string, label: string, statements: string[], required: boolean) {
  if (statements.length === 0) return;
  const file = path.join(TMP_DIR, `seed-${label}.sql`);
  // PRAGMA so the FK references between profiles/accounts/categories don't trip
  // on insertion order; we order inserts correctly anyway.
  fs.writeFileSync(file, statements.join(";\n") + ";\n", "utf8");
  try {
    runD1File(db, file);
    console.log(`  ✓ ${label} (${statements.length} statements → ${db})`);
  } catch (e) {
    if (required) throw e;
    console.warn(`  ⚠ ${label} skipped (non-fatal): ${(e as Error).message.split("\n")[0]}`);
  }
}

// ── SQL value helpers ──────────────────────────────────────────────────────--
const q = (s: string | null) => (s === null ? "NULL" : `'${s.replace(/'/g, "''")}'`);
const n = (v: number | null) => (v === null ? "NULL" : String(Math.round(v)));
const dollars = (d: number) => Math.round(d * 100);
// Deterministic, valid v4-format UUID from a stable seed string. Transaction ids
// MUST be UUIDs: GET /api/transactions/[id] validates `z.string().uuid()`, so
// non-UUID ids (the old `demo-…-tx-N`) 400 on the detail screen even though the
// list loads. SHA-256 → fixed UUID keeps the seed idempotent.
function seedTxUuid(seed: string): string {
  const h = createHash("sha256").update(seed).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

// ── time helpers (all UTC) ─────────────────────────────────────────────────--
const NOW = new Date();
const Y = NOW.getUTCFullYear();
const M = NOW.getUTCMonth();

function monthDate(offset: number, day: number): string {
  return new Date(Date.UTC(Y, M - offset, day)).toISOString().slice(0, 10);
}
function monthKey(offset: number): string {
  return new Date(Date.UTC(Y, M - offset, 1)).toISOString().slice(0, 10); // YYYY-MM-01
}
function daysAgoISO(days: number): string {
  return new Date(NOW.getTime() - days * 86_400_000).toISOString();
}
function daysAheadISO(days: number): string {
  return new Date(NOW.getTime() + days * 86_400_000).toISOString();
}
function monthsAgoDate(months: number): string {
  return new Date(Date.UTC(Y, M - months, 15)).toISOString();
}
function mostRecentMonday(): string {
  const d = new Date(Date.UTC(Y, M, NOW.getUTCDate()));
  const dow = d.getUTCDay(); // 0=Sun
  const back = dow === 0 ? 6 : dow - 1;
  d.setUTCDate(d.getUTCDate() - back);
  return d.toISOString().slice(0, 10);
}

// ── data model ─────────────────────────────────────────────────────────────--
interface AcctSpec {
  slug: string; name: string;
  type: "depository" | "credit" | "loan" | "investment";
  subtype: "checking" | "savings" | "credit card" | "auto" | "student" | "other";
  balance: number; // dollars (owed amount for credit/loan, positive)
}
interface GoalSpec {
  slug: string; name: string; emoji: string;
  type: "savings" | "emergency_fund" | "sinking_fund" | "debt_payoff";
  target: number; current: number; targetMonthsOut: number | null;
}
interface DebtSpec {
  slug: string; name: string;
  type: "credit_card" | "student_loan" | "auto" | "mortgage" | "personal" | "medical" | "other";
  balance: number; original: number; aprPct: number; minPayment: number;
}
interface ClientSpec {
  key: string; name: string;
  lastActiveDays: number;
  plaid: "active" | "needs_reauth";
  institution: string;
  monthlyIncome: number;     // dollars, net take-home (split biweekly)
  pretax: { k401: number; match: number; hsa: number; gross: number };
  normalSpend: number;       // dollars, typical monthly expense target
  currentMult: number;       // current-month spend multiplier (>1 = over budget)
  bumpDiningShopping: boolean;
  healthScore: number;
  monthlyTransfer: number;   // dollars moved to savings each month (excluded from spend)
  accounts: AcctSpec[];
  goals: GoalSpec[];
  debts: DebtSpec[];
  cadence: { cadence: "weekly" | "biweekly" | "monthly" | "quarterly"; nextDays: number } | null;
  /** Budget method (varied across the roster so the demo shows the coach's
   *  per-method client cards). Only methods whose data lives entirely in
   *  budget_setup.method_data — zero-based/custom/envelope need their own
   *  tables populated and would demo as "missing data" otherwise. */
  method: {
    name: "plan_ahead" | "fifty_thirty_twenty" | "pay_yourself_first";
    /** Serialized into budget_setup.method_data. */
    data: Record<string, number | string>;
  };
}

// Monthly expense template (cents) — scaled per client to hit normalSpend.
// `icon`/`color` mirror the production default-category palette
// (lib/onboarding/default-categories.ts) so demo data looks like real data —
// without them every glyph tile rendered the same muted fallback color.
const TEMPLATE: { slug: string; name: string; base: number; tx: number; icon: string; color: string; merchants: string[] }[] = [
  { slug: "housing", name: "Housing", base: dollars(2000), tx: 1, icon: "🏠", color: "#6366f1", merchants: ["Sunrise Property Mgmt"] },
  { slug: "groceries", name: "Groceries", base: dollars(900), tx: 3, icon: "🛒", color: "#f59e0b", merchants: ["Whole Foods", "Trader Joe's", "Kroger", "Safeway"] },
  { slug: "restaurants", name: "Restaurants", base: dollars(550), tx: 2, icon: "🍽️", color: "#f97316", merchants: ["Chipotle", "Olive Garden", "DoorDash", "Starbucks"] },
  { slug: "transport", name: "Transportation", base: dollars(450), tx: 2, icon: "🚗", color: "#7c3aed", merchants: ["Shell", "Chevron", "Uber"] },
  { slug: "utilities", name: "Utilities", base: dollars(350), tx: 1, icon: "💡", color: "#8b5cf6", merchants: ["City Power & Water"] },
  { slug: "shopping", name: "Shopping", base: dollars(500), tx: 2, icon: "🛍️", color: "#ec4899", merchants: ["Amazon", "Target", "Best Buy"] },
  { slug: "healthcare", name: "Healthcare", base: dollars(250), tx: 1, icon: "🏥", color: "#dc2626", merchants: ["CVS Pharmacy", "Kaiser Permanente"] },
  { slug: "entertainment", name: "Entertainment", base: dollars(300), tx: 1, icon: "🎬", color: "#0ea5e9", merchants: ["AMC Theatres", "Steam", "Ticketmaster"] },
  { slug: "subscriptions", name: "Subscriptions", base: dollars(120), tx: 1, icon: "📺", color: "#06b6d4", merchants: ["Netflix", "Spotify", "The NYT"] },
  { slug: "insurance", name: "Insurance", base: dollars(280), tx: 1, icon: "🛡️", color: "#0891b2", merchants: ["Geico", "State Farm"] },
];
const TEMPLATE_TOTAL = TEMPLATE.reduce((s, c) => s + c.base, 0);

// Deterministic per-month variation so the 6-month trend bars differ.
const MONTH_VARIATION = [1.0, 0.97, 1.05, 0.92, 1.02, 0.95];

const CLIENTS: ClientSpec[] = [
  {
    key: "henderson", name: "Sarah Henderson", lastActiveDays: 1, plaid: "active",
    institution: "Chase", monthlyIncome: 8000,
    pretax: { k401: 800, match: 400, hsa: 250, gross: 10500 },
    normalSpend: 6000, currentMult: 1.0, bumpDiningShopping: false, healthScore: 88,
    monthlyTransfer: 1500,
    accounts: [
      { slug: "chk", name: "Chase Total Checking", type: "depository", subtype: "checking", balance: 4200 },
      { slug: "sav", name: "Chase Savings", type: "depository", subtype: "savings", balance: 18500 },
      { slug: "cc", name: "Chase Sapphire", type: "credit", subtype: "credit card", balance: 1200 },
      { slug: "inv", name: "Fidelity Brokerage", type: "investment", subtype: "other", balance: 42000 },
    ],
    goals: [
      { slug: "ef", name: "Emergency Fund", emoji: "🛟", type: "emergency_fund", target: 15000, current: 15000, targetMonthsOut: null },
      { slug: "hawaii", name: "Hawaii Trip", emoji: "🏝️", type: "sinking_fund", target: 5000, current: 3200, targetMonthsOut: 4 },
      { slug: "house", name: "House Down Payment", emoji: "🏡", type: "savings", target: 50000, current: 12000, targetMonthsOut: 36 },
    ],
    debts: [
      { slug: "auto", name: "Honda Auto Loan", type: "auto", balance: 9800, original: 24000, aprPct: 4.9, minPayment: 410 },
    ],
    cadence: { cadence: "monthly", nextDays: 12 },
    // Three buckets: fixed $3,300 / day-to-day $2,700 / sinking funds $1,500.
    method: { name: "plan_ahead", data: { fixed_total_cents: 330000, daytoday_budget_cents: 270000, sinking_total_cents: 150000 } },
  },
  {
    key: "bell", name: "Marcus Bell", lastActiveDays: 3, plaid: "active",
    institution: "Bank of America", monthlyIncome: 6000,
    pretax: { k401: 300, match: 150, hsa: 0, gross: 7600 },
    normalSpend: 5400, currentMult: 1.3, bumpDiningShopping: true, healthScore: 54,
    monthlyTransfer: 200,
    accounts: [
      { slug: "chk", name: "BofA Advantage Checking", type: "depository", subtype: "checking", balance: 1150 },
      { slug: "sav", name: "BofA Savings", type: "depository", subtype: "savings", balance: 2400 },
      { slug: "cc", name: "BofA Cash Rewards", type: "credit", subtype: "credit card", balance: 8500 },
      { slug: "auto", name: "Toyota Auto Loan", type: "loan", subtype: "auto", balance: 14200 },
    ],
    goals: [
      { slug: "ef", name: "Emergency Fund", emoji: "🛟", type: "emergency_fund", target: 10000, current: 1500, targetMonthsOut: 2 },
      { slug: "debt", name: "Pay Off Credit Card", emoji: "💳", type: "debt_payoff", target: 8500, current: 0, targetMonthsOut: 18 },
    ],
    debts: [
      { slug: "cc", name: "BofA Cash Rewards", type: "credit_card", balance: 8500, original: 9000, aprPct: 22.99, minPayment: 255 },
      { slug: "auto", name: "Toyota Auto Loan", type: "auto", balance: 14200, original: 22000, aprPct: 6.4, minPayment: 380 },
    ],
    cadence: { cadence: "biweekly", nextDays: 5 },
    method: { name: "fifty_thirty_twenty", data: { needs_target_pct: 50, wants_target_pct: 30, savings_target_pct: 20 } },
  },
  {
    key: "nair", name: "Priya Nair", lastActiveDays: 9, plaid: "needs_reauth",
    institution: "Wells Fargo", monthlyIncome: 5500,
    pretax: { k401: 450, match: 220, hsa: 150, gross: 7200 },
    normalSpend: 4675, currentMult: 1.0, bumpDiningShopping: false, healthScore: 72,
    monthlyTransfer: 600,
    accounts: [
      { slug: "chk", name: "Wells Fargo Everyday Checking", type: "depository", subtype: "checking", balance: 3300 },
      { slug: "sav", name: "Wells Fargo Way2Save", type: "depository", subtype: "savings", balance: 6800 },
      { slug: "cc", name: "Wells Fargo Active Cash", type: "credit", subtype: "credit card", balance: 2100 },
    ],
    goals: [
      { slug: "car", name: "New Car Fund", emoji: "🚗", type: "sinking_fund", target: 20000, current: 9000, targetMonthsOut: 10 },
      { slug: "ef", name: "Emergency Fund", emoji: "🛟", type: "emergency_fund", target: 8000, current: 8000, targetMonthsOut: null },
    ],
    debts: [],
    cadence: { cadence: "monthly", nextDays: 20 },
    // PYF: $600/mo savings-first target on $5,500 take-home.
    method: { name: "pay_yourself_first", data: { savings_target_type: "fixed_amount", savings_target_value: 60000, savings_target_cents: 60000, available_to_spend_cents: 490000 } },
  },
  {
    key: "garcia", name: "Diego Garcia", lastActiveDays: 45, plaid: "active",
    institution: "Citi", monthlyIncome: 7000,
    pretax: { k401: 600, match: 300, hsa: 200, gross: 9100 },
    normalSpend: 5600, currentMult: 0.97, bumpDiningShopping: false, healthScore: 80,
    monthlyTransfer: 900,
    accounts: [
      { slug: "chk", name: "Citi Checking", type: "depository", subtype: "checking", balance: 5600 },
      { slug: "sav", name: "Citi Accelerate Savings", type: "depository", subtype: "savings", balance: 12000 },
      { slug: "cc", name: "Citi Double Cash", type: "credit", subtype: "credit card", balance: 900 },
      { slug: "loan", name: "Federal Student Loan", type: "loan", subtype: "student", balance: 19500 },
    ],
    goals: [
      { slug: "vac", name: "Family Vacation", emoji: "✈️", type: "sinking_fund", target: 4000, current: 2500, targetMonthsOut: 6 },
      { slug: "ef", name: "Emergency Fund", emoji: "🛟", type: "emergency_fund", target: 18000, current: 11000, targetMonthsOut: 12 },
    ],
    debts: [
      { slug: "loan", name: "Federal Student Loan", type: "student_loan", balance: 19500, original: 32000, aprPct: 5.5, minPayment: 290 },
    ],
    cadence: null,
    method: { name: "plan_ahead", data: { fixed_total_cents: 310000, daytoday_budget_cents: 250000, sinking_total_cents: 140000 } },
  },
];

// Category set per client: 1 income + template expenses + 2 transfer.
function clientCategories(c: ClientSpec) {
  const cats: { id: string; name: string; kind: string; isIncome: number; icon: string; color: string }[] = [
    { id: `demo-${c.key}-cat-income`, name: "Paycheck", kind: "income", isIncome: 1, icon: "💵", color: "#10b981" },
    ...TEMPLATE.map((t) => ({ id: `demo-${c.key}-cat-${t.slug}`, name: t.name, kind: "expense", isIncome: 0, icon: t.icon, color: t.color })),
    { id: `demo-${c.key}-cat-transfer`, name: "Account transfer", kind: "transfer", isIncome: 0, icon: "🔁", color: "#64748b" },
    { id: `demo-${c.key}-cat-ccpay`, name: "Credit card payment", kind: "transfer", isIncome: 0, icon: "💳", color: "#94a3b8" },
  ];
  return cats;
}

function pick<T>(arr: T[], i: number): T { return arr[i % arr.length]!; }

// ── builders ───────────────────────────────────────────────────────────────--
const PERIOD_END_30 = daysAheadISO(30);

function buildCoreRequired(coachId: string): string[] {
  const out: string[] = [];

  // Coach profile + subscription
  out.push(
    `INSERT OR REPLACE INTO profiles (id, full_name, role, status, onboarding_completed_at, coach_connection_code, last_active_at)
     VALUES (${q(coachId)}, 'Jordan Avery', 'coach', 'active', ${q(daysAgoISO(120))}, 'MIC-DEMO01', ${q(daysAgoISO(0))})`
  );
  out.push(
    `INSERT OR REPLACE INTO coach_profiles (id, display_name, bio, specialties, email, application_status, approved_at, is_accepting_clients, client_limit)
     VALUES (${q(coachId)}, 'Jordan Avery, AFC®', 'Accredited Financial Counselor helping families build savings habits and pay down debt.', '["debt payoff","budgeting","first-time savers"]', ${q(COACH_EMAIL)}, 'approved', ${q(daysAgoISO(120))}, 1, 30)`
  );
  out.push(
    `INSERT OR REPLACE INTO coach_subscriptions (id, coach_id, plan, status, client_limit, current_period_ends_at)
     VALUES ('demo-coachsub', ${q(coachId)}, 'growth', 'active', 30, ${q(PERIOD_END_30)})`
  );

  for (const c of CLIENTS) {
    const uid = `demo-client-${c.key}`;

    // profile
    out.push(
      `INSERT OR REPLACE INTO profiles (id, full_name, role, status, onboarding_completed_at, last_active_at, monthly_income_cents, pretax_401k_cents, pretax_match_cents, pretax_hsa_cents, gross_income_cents, pretax_source, created_at)
       VALUES (${q(uid)}, ${q(c.name)}, 'customer', 'active', ${q(daysAgoISO(200))}, ${q(daysAgoISO(c.lastActiveDays))}, ${n(dollars(c.monthlyIncome))}, ${n(dollars(c.pretax.k401))}, ${n(dollars(c.pretax.match))}, ${n(dollars(c.pretax.hsa))}, ${n(dollars(c.pretax.gross))}, 'manual', ${q(monthsAgoDate(8))})`
    );

    // consumer subscription (active) so a client login would gate through too
    out.push(
      `INSERT OR REPLACE INTO subscriptions (id, user_id, plan, status, current_period_ends_at)
       VALUES ('demo-sub-${c.key}', ${q(uid)}, 'monthly', 'active', ${q(PERIOD_END_30)})`
    );

    // budget method (varied across the roster — see ClientSpec.method) so the
    // coach dashboard shows per-method client cards, not four method-less rows
    out.push(
      `INSERT OR REPLACE INTO budget_setup (id, user_id, budget_method, setup_version, monthly_income_cents, method_data, completed_at, created_at, updated_at)
       VALUES ('demo-setup-${c.key}', ${q(uid)}, ${q(c.method.name)}, 1, ${n(dollars(c.monthlyIncome))}, ${q(JSON.stringify(c.method.data))}, ${q(daysAgoISO(60))}, ${q(monthsAgoDate(2))}, ${q(daysAgoISO(60))})`
    );

    // coach connection (active)
    out.push(
      `INSERT OR REPLACE INTO coach_connections (id, customer_id, coach_id, status, invited_at, accepted_at)
       VALUES ('demo-conn-${c.key}', ${q(uid)}, ${q(coachId)}, 'active', ${q(monthsAgoDate(6))}, ${q(monthsAgoDate(6))})`
    );

    // plaid item
    const itemId = `demo-${c.key}-item`;
    const reauth = c.plaid === "needs_reauth";
    out.push(
      `INSERT OR REPLACE INTO plaid_items (id, user_id, item_id, access_token_encrypted, institution_name, status, last_synced_at, requires_reauth_at, last_error)
       VALUES (${q(itemId)}, ${q(uid)}, ${q(itemId)}, 'demo-encrypted-token', ${q(c.institution)}, ${q(c.plaid)}, ${q(daysAgoISO(reauth ? 6 : 0))}, ${reauth ? q(daysAgoISO(6)) : "NULL"}, ${reauth ? q("ITEM_LOGIN_REQUIRED") : "NULL"})`
    );

    // accounts
    for (const a of c.accounts) {
      const aid = `demo-${c.key}-acct-${a.slug}`;
      out.push(
        `INSERT OR REPLACE INTO accounts (id, user_id, name, mask, type, subtype, institution_name, current_balance_cents, available_balance_cents, is_manual, plaid_account_id, plaid_item_id, balance_updated_at)
         VALUES (${q(aid)}, ${q(uid)}, ${q(a.name)}, '${(1000 + a.slug.length * 7) % 10000}', ${q(a.type)}, ${q(a.subtype)}, ${q(c.institution)}, ${n(dollars(a.balance))}, ${n(dollars(a.balance))}, 0, ${q(aid)}, ${q(itemId)}, ${q(daysAgoISO(c.lastActiveDays))})`
      );
    }

    // categories
    for (let i = 0; i < clientCategories(c).length; i++) {
      const cat = clientCategories(c)[i]!;
      out.push(
        `INSERT OR REPLACE INTO categories (id, user_id, name, kind, is_income, icon, color, sort_order)
         VALUES (${q(cat.id)}, ${q(uid)}, ${q(cat.name)}, ${q(cat.kind)}, ${cat.isIncome}, ${q(cat.icon)}, ${q(cat.color)}, ${i})`
      );
    }

    // current-month budgets (one per template expense category)
    const normalScale = (c.normalSpend * 100) / TEMPLATE_TOTAL;
    for (const t of TEMPLATE) {
      const amt = Math.round(t.base * normalScale);
      out.push(
        `INSERT OR REPLACE INTO budgets (id, user_id, category_id, month, amount_cents)
         VALUES ('demo-${c.key}-budget-${t.slug}', ${q(uid)}, ${q(`demo-${c.key}-cat-${t.slug}`)}, ${q(monthKey(0))}, ${n(amt)})`
      );
    }

    // goals
    for (const g of c.goals) {
      const targetDate = g.targetMonthsOut === null
        ? "NULL"
        : q(new Date(Date.UTC(Y, M + g.targetMonthsOut, 15)).toISOString().slice(0, 10));
      out.push(
        `INSERT OR REPLACE INTO goals (id, user_id, name, type, target_amount_cents, current_amount_cents, target_date, status, emoji, created_at)
         VALUES ('demo-${c.key}-goal-${g.slug}', ${q(uid)}, ${q(g.name)}, ${q(g.type)}, ${n(dollars(g.target))}, ${n(dollars(g.current))}, ${targetDate}, 'active', ${q(g.emoji)}, ${q(monthsAgoDate(5))})`
      );
    }
  }
  return out;
}

function buildCoreBonus(): string[] {
  const out: string[] = [];
  const monday = mostRecentMonday();
  for (const c of CLIENTS) {
    const uid = `demo-client-${c.key}`;

    // debts
    for (const d of c.debts) {
      out.push(
        `INSERT OR REPLACE INTO debts (id, user_id, name, type, balance_cents, original_balance_cents, apr_basis_points, min_payment_cents)
         VALUES ('demo-${c.key}-debt-${d.slug}', ${q(uid)}, ${q(d.name)}, ${q(d.type)}, ${n(dollars(d.balance))}, ${n(dollars(d.original))}, ${n(d.aprPct * 100)}, ${n(dollars(d.minPayment))})`
      );
    }

    // net-worth snapshots: 6 months trending up to current.
    const assets = c.accounts.filter((a) => a.type === "depository" || a.type === "investment").reduce((s, a) => s + a.balance, 0);
    const debt = c.accounts.filter((a) => a.type === "credit" || a.type === "loan").reduce((s, a) => s + a.balance, 0);
    for (let off = 5; off >= 0; off--) {
      const growth = 1 - off * 0.02; // older months slightly lower
      const aC = dollars(assets * growth);
      const dC = dollars(debt * (1 + off * 0.015)); // debt slightly higher in the past
      out.push(
        `INSERT OR REPLACE INTO net_worth_snapshots (id, user_id, month, net_worth_cents, assets_cents, debts_cents)
         VALUES ('demo-${c.key}-nw-${off}', ${q(uid)}, ${q(monthKey(off))}, ${n(aC - dC)}, ${n(aC)}, ${n(dC)})`
      );
    }

    // budget-health score (latest week)
    const comp = JSON.stringify({ spendingVsBudget: c.healthScore, savingsRate: c.healthScore, categoryConsistency: c.healthScore, engagement: c.lastActiveDays <= 7 ? 90 : 40 });
    out.push(
      `INSERT OR REPLACE INTO budget_health_scores (id, user_id, score, score_date, components)
       VALUES ('demo-${c.key}-bhs', ${q(uid)}, ${c.healthScore}, ${q(monday)}, ${q(comp)})`
    );
  }
  return out;
}

function buildLedger(): string[] {
  const out: string[] = [];
  for (const c of CLIENTS) {
    const uid = `demo-client-${c.key}`;
    const normalScale = (c.normalSpend * 100) / TEMPLATE_TOTAL;
    let txN = 0;

    for (let off = 0; off < 6; off++) {
      const variation = off === 0 ? c.currentMult : pick(MONTH_VARIATION, off);
      const scale = normalScale * variation;

      // two biweekly paychecks (negative = inflow)
      for (const day of [1, 15]) {
        const id = seedTxUuid(`${c.key}-tx-${txN++}`);
        out.push(
          `INSERT OR REPLACE INTO transactions (id, user_id, account_id, category_id, date, amount_cents, merchant_name, merchant_name_normalized, name, pending, is_manual, plaid_transaction_id, category_source)
           VALUES (${q(id)}, ${q(uid)}, ${q(`demo-${c.key}-acct-chk`)}, ${q(`demo-${c.key}-cat-income`)}, ${q(monthDate(off, day))}, ${n(-Math.round(dollars(c.monthlyIncome) / 2))}, 'Employer Payroll', 'Employer Payroll', 'DIRECT DEPOSIT - PAYROLL', 0, 0, ${q(id)}, 'system')`
        );
      }

      // expense transactions per template category
      for (let ti = 0; ti < TEMPLATE.length; ti++) {
        const t = TEMPLATE[ti]!;
        let catTotal = t.base * scale;
        if (off === 0 && c.bumpDiningShopping && t.slug === "restaurants") catTotal *= 1.8;
        if (off === 0 && c.bumpDiningShopping && t.slug === "shopping") catTotal *= 2.2;
        const per = catTotal / t.tx;
        for (let k = 0; k < t.tx; k++) {
          const id = seedTxUuid(`${c.key}-tx-${txN++}`);
          const day = 3 + ((ti * 3 + k * 7) % 25);
          const merchant = pick(t.merchants, ti + k);
          // small deterministic jitter ±8%
          const jitter = 1 + (((ti + k) % 5) - 2) * 0.04;
          const amt = Math.round(per * jitter);
          out.push(
            `INSERT OR REPLACE INTO transactions (id, user_id, account_id, category_id, date, amount_cents, merchant_name, merchant_name_normalized, name, pending, is_manual, plaid_transaction_id, category_source)
             VALUES (${q(id)}, ${q(uid)}, ${q(`demo-${c.key}-acct-${t.slug === "housing" ? "chk" : "cc"}`)}, ${q(`demo-${c.key}-cat-${t.slug}`)}, ${q(monthDate(off, day))}, ${n(amt)}, ${q(merchant)}, ${q(merchant)}, ${q(merchant.toUpperCase())}, 0, 0, ${q(id)}, 'system')`
          );
        }
      }

      // monthly transfer to savings (positive outflow, transfer category → excluded from spend)
      if (c.monthlyTransfer > 0) {
        const id = seedTxUuid(`${c.key}-tx-${txN++}`);
        out.push(
          `INSERT OR REPLACE INTO transactions (id, user_id, account_id, category_id, date, amount_cents, merchant_name, merchant_name_normalized, name, pending, is_manual, plaid_transaction_id, category_source)
           VALUES (${q(id)}, ${q(uid)}, ${q(`demo-${c.key}-acct-chk`)}, ${q(`demo-${c.key}-cat-transfer`)}, ${q(monthDate(off, 16))}, ${n(dollars(c.monthlyTransfer))}, 'Transfer to Savings', 'Transfer to Savings', 'ONLINE TRANSFER TO SAVINGS', 0, 0, ${q(id)}, 'system')`
        );
      }
    }
  }
  return out;
}

function buildSessions(coachId: string): string[] {
  const out: string[] = [];
  for (const c of CLIENTS) {
    if (!c.cadence) continue;
    const uid = `demo-client-${c.key}`;
    out.push(
      `INSERT OR REPLACE INTO coach_meeting_cadences (id, coach_id, client_id, cadence, next_session_at)
       VALUES ('demo-cad-${c.key}', ${q(coachId)}, ${q(uid)}, ${q(c.cadence.cadence)}, ${q(daysAheadISO(c.cadence.nextDays))})`
    );
  }
  return out;
}

// ── review-mode builders (one password consumer + a connected coach) ────────
// Reuses the "Sarah Henderson" spec (CLIENTS[0]) but writes every row under the
// real Supabase auth UUIDs so the accounts are actually loggable-in. Child-row
// ids use the `demo-review-*` prefix so they never collide with the sales-demo
// rows and `--review --clean` can target them.
function reviewSpec(): ClientSpec {
  return { ...CLIENTS[0]!, key: REVIEW_CLIENT_KEY, name: REVIEW_CONSUMER_NAME };
}

function buildReviewCore(consumerUid: string, coachUid: string): string[] {
  const c = reviewSpec();
  const out: string[] = [];

  // Coach profile + approved coach_profile + active subscription.
  out.push(
    `INSERT OR REPLACE INTO profiles (id, full_name, role, status, onboarding_completed_at, coach_connection_code, last_active_at)
     VALUES (${q(coachUid)}, 'Jordan Avery', 'coach', 'active', ${q(daysAgoISO(120))}, 'MIC-REV01', ${q(daysAgoISO(0))})`
  );
  out.push(
    `INSERT OR REPLACE INTO coach_profiles (id, display_name, bio, specialties, email, application_status, approved_at, is_accepting_clients, client_limit)
     VALUES (${q(coachUid)}, 'Jordan Avery, AFC®', 'Accredited Financial Counselor helping families build savings habits and pay down debt.', '["debt payoff","budgeting","first-time savers"]', ${q(REVIEW_COACH_EMAIL)}, 'approved', ${q(daysAgoISO(120))}, 1, 30)`
  );
  out.push(
    `INSERT OR REPLACE INTO coach_subscriptions (id, coach_id, plan, status, client_limit, current_period_ends_at)
     VALUES ('review-coachsub', ${q(coachUid)}, 'growth', 'active', 30, ${q(PERIOD_END_30)})`
  );

  const uid = consumerUid;
  // Consumer profile — onboarding-complete + active so it clears the app gate
  // (un-onboarded → onboarding wizard; no active sub → Paywall; neither is a
  // usable screenshot).
  out.push(
    `INSERT OR REPLACE INTO profiles (id, full_name, role, status, onboarding_completed_at, last_active_at, monthly_income_cents, pretax_401k_cents, pretax_match_cents, pretax_hsa_cents, gross_income_cents, pretax_source, created_at)
     VALUES (${q(uid)}, ${q(c.name)}, 'customer', 'active', ${q(daysAgoISO(200))}, ${q(daysAgoISO(c.lastActiveDays))}, ${n(dollars(c.monthlyIncome))}, ${n(dollars(c.pretax.k401))}, ${n(dollars(c.pretax.match))}, ${n(dollars(c.pretax.hsa))}, ${n(dollars(c.pretax.gross))}, 'manual', ${q(monthsAgoDate(8))})`
  );
  out.push(
    `INSERT OR REPLACE INTO subscriptions (id, user_id, plan, status, current_period_ends_at)
     VALUES ('review-sub', ${q(uid)}, 'monthly', 'active', ${q(PERIOD_END_30)})`
  );
  out.push(
    `INSERT OR REPLACE INTO budget_setup (id, user_id, budget_method, setup_version, monthly_income_cents, method_data, completed_at, created_at, updated_at)
     VALUES ('review-setup', ${q(uid)}, ${q(c.method.name)}, 1, ${n(dollars(c.monthlyIncome))}, ${q(JSON.stringify(c.method.data))}, ${q(daysAgoISO(60))}, ${q(monthsAgoDate(2))}, ${q(daysAgoISO(60))})`
  );
  out.push(
    `INSERT OR REPLACE INTO coach_connections (id, customer_id, coach_id, status, invited_at, accepted_at)
     VALUES ('review-conn', ${q(uid)}, ${q(coachUid)}, 'active', ${q(monthsAgoDate(6))}, ${q(monthsAgoDate(6))})`
  );

  const itemId = `demo-${c.key}-item`;
  out.push(
    `INSERT OR REPLACE INTO plaid_items (id, user_id, item_id, access_token_encrypted, institution_name, status, last_synced_at, requires_reauth_at, last_error)
     VALUES (${q(itemId)}, ${q(uid)}, ${q(itemId)}, 'demo-encrypted-token', ${q(c.institution)}, 'active', ${q(daysAgoISO(0))}, NULL, NULL)`
  );
  for (const a of c.accounts) {
    const aid = `demo-${c.key}-acct-${a.slug}`;
    out.push(
      `INSERT OR REPLACE INTO accounts (id, user_id, name, mask, type, subtype, institution_name, current_balance_cents, available_balance_cents, is_manual, plaid_account_id, plaid_item_id, balance_updated_at)
       VALUES (${q(aid)}, ${q(uid)}, ${q(a.name)}, '${(1000 + a.slug.length * 7) % 10000}', ${q(a.type)}, ${q(a.subtype)}, ${q(c.institution)}, ${n(dollars(a.balance))}, ${n(dollars(a.balance))}, 0, ${q(aid)}, ${q(itemId)}, ${q(daysAgoISO(c.lastActiveDays))})`
    );
  }
  const cats = clientCategories(c);
  for (let i = 0; i < cats.length; i++) {
    const cat = cats[i]!;
    out.push(
      `INSERT OR REPLACE INTO categories (id, user_id, name, kind, is_income, icon, color, sort_order)
       VALUES (${q(cat.id)}, ${q(uid)}, ${q(cat.name)}, ${q(cat.kind)}, ${cat.isIncome}, ${q(cat.icon)}, ${q(cat.color)}, ${i})`
    );
  }
  const normalScale = (c.normalSpend * 100) / TEMPLATE_TOTAL;
  for (const t of TEMPLATE) {
    const amt = Math.round(t.base * normalScale);
    out.push(
      `INSERT OR REPLACE INTO budgets (id, user_id, category_id, month, amount_cents)
       VALUES ('demo-${c.key}-budget-${t.slug}', ${q(uid)}, ${q(`demo-${c.key}-cat-${t.slug}`)}, ${q(monthKey(0))}, ${n(amt)})`
    );
  }
  for (const g of c.goals) {
    const targetDate = g.targetMonthsOut === null
      ? "NULL"
      : q(new Date(Date.UTC(Y, M + g.targetMonthsOut, 15)).toISOString().slice(0, 10));
    out.push(
      `INSERT OR REPLACE INTO goals (id, user_id, name, type, target_amount_cents, current_amount_cents, target_date, status, emoji, created_at)
       VALUES ('demo-${c.key}-goal-${g.slug}', ${q(uid)}, ${q(g.name)}, ${q(g.type)}, ${n(dollars(g.target))}, ${n(dollars(g.current))}, ${targetDate}, 'active', ${q(g.emoji)}, ${q(monthsAgoDate(5))})`
    );
  }
  return out;
}

function buildReviewLedger(consumerUid: string): string[] {
  const out: string[] = [];
  const c = reviewSpec();
  const uid = consumerUid;
  const normalScale = (c.normalSpend * 100) / TEMPLATE_TOTAL;
  let txN = 0;
  for (let off = 0; off < 6; off++) {
    const variation = off === 0 ? c.currentMult : pick(MONTH_VARIATION, off);
    const scale = normalScale * variation;
    for (const day of [1, 15]) {
      const id = seedTxUuid(`${c.key}-tx-${txN++}`);
      out.push(
        `INSERT OR REPLACE INTO transactions (id, user_id, account_id, category_id, date, amount_cents, merchant_name, merchant_name_normalized, name, pending, is_manual, plaid_transaction_id, category_source)
         VALUES (${q(id)}, ${q(uid)}, ${q(`demo-${c.key}-acct-chk`)}, ${q(`demo-${c.key}-cat-income`)}, ${q(monthDate(off, day))}, ${n(-Math.round(dollars(c.monthlyIncome) / 2))}, 'Employer Payroll', 'Employer Payroll', 'DIRECT DEPOSIT - PAYROLL', 0, 0, ${q(id)}, 'system')`
      );
    }
    for (let ti = 0; ti < TEMPLATE.length; ti++) {
      const t = TEMPLATE[ti]!;
      const catTotal = t.base * scale;
      const per = catTotal / t.tx;
      for (let k = 0; k < t.tx; k++) {
        const id = seedTxUuid(`${c.key}-tx-${txN++}`);
        const day = 3 + ((ti * 3 + k * 7) % 25);
        const merchant = pick(t.merchants, ti + k);
        const jitter = 1 + (((ti + k) % 5) - 2) * 0.04;
        const amt = Math.round(per * jitter);
        out.push(
          `INSERT OR REPLACE INTO transactions (id, user_id, account_id, category_id, date, amount_cents, merchant_name, merchant_name_normalized, name, pending, is_manual, plaid_transaction_id, category_source)
           VALUES (${q(id)}, ${q(uid)}, ${q(`demo-${c.key}-acct-${t.slug === "housing" ? "chk" : "cc"}`)}, ${q(`demo-${c.key}-cat-${t.slug}`)}, ${q(monthDate(off, day))}, ${n(amt)}, ${q(merchant)}, ${q(merchant)}, ${q(merchant.toUpperCase())}, 0, 0, ${q(id)}, 'system')`
        );
      }
    }
    if (c.monthlyTransfer > 0) {
      const id = seedTxUuid(`${c.key}-tx-${txN++}`);
      out.push(
        `INSERT OR REPLACE INTO transactions (id, user_id, account_id, category_id, date, amount_cents, merchant_name, merchant_name_normalized, name, pending, is_manual, plaid_transaction_id, category_source)
         VALUES (${q(id)}, ${q(uid)}, ${q(`demo-${c.key}-acct-chk`)}, ${q(`demo-${c.key}-cat-transfer`)}, ${q(monthDate(off, 16))}, ${n(dollars(c.monthlyTransfer))}, 'Transfer to Savings', 'Transfer to Savings', 'ONLINE TRANSFER TO SAVINGS', 0, 0, ${q(id)}, 'system')`
      );
    }
  }
  return out;
}

function buildReviewBonus(consumerUid: string): string[] {
  const out: string[] = [];
  const c = reviewSpec();
  const uid = consumerUid;
  const monday = mostRecentMonday();
  for (const d of c.debts) {
    out.push(
      `INSERT OR REPLACE INTO debts (id, user_id, name, type, balance_cents, original_balance_cents, apr_basis_points, min_payment_cents)
       VALUES ('demo-${c.key}-debt-${d.slug}', ${q(uid)}, ${q(d.name)}, ${q(d.type)}, ${n(dollars(d.balance))}, ${n(dollars(d.original))}, ${n(d.aprPct * 100)}, ${n(dollars(d.minPayment))})`
    );
  }
  const assets = c.accounts.filter((a) => a.type === "depository" || a.type === "investment").reduce((s, a) => s + a.balance, 0);
  const debt = c.accounts.filter((a) => a.type === "credit" || a.type === "loan").reduce((s, a) => s + a.balance, 0);
  for (let off = 5; off >= 0; off--) {
    const growth = 1 - off * 0.02;
    const aC = dollars(assets * growth);
    const dC = dollars(debt * (1 + off * 0.015));
    out.push(
      `INSERT OR REPLACE INTO net_worth_snapshots (id, user_id, month, net_worth_cents, assets_cents, debts_cents)
       VALUES ('demo-${c.key}-nw-${off}', ${q(uid)}, ${q(monthKey(off))}, ${n(aC - dC)}, ${n(aC)}, ${n(dC)})`
    );
  }
  const comp = JSON.stringify({ spendingVsBudget: c.healthScore, savingsRate: c.healthScore, categoryConsistency: c.healthScore, engagement: 90 });
  out.push(
    `INSERT OR REPLACE INTO budget_health_scores (id, user_id, score, score_date, components)
     VALUES ('demo-${c.key}-bhs', ${q(uid)}, ${c.healthScore}, ${q(monday)}, ${q(comp)})`
  );
  return out;
}

// Minimal un-onboarded consumer for the onboarding-screenshot flow: a profile
// with onboarding_completed_at NULL (so the app routes it to /onboarding/welcome)
// plus an active subscription. No budget/data — onboarding hasn't run yet.
function buildReviewOnboardCore(onboardUid: string): string[] {
  return [
    `INSERT OR REPLACE INTO profiles (id, full_name, role, status, onboarding_completed_at, last_active_at, created_at)
     VALUES (${q(onboardUid)}, 'New User', 'customer', 'active', NULL, ${q(daysAgoISO(0))}, ${q(daysAgoISO(0))})`,
    `INSERT OR REPLACE INTO subscriptions (id, user_id, plan, status, current_period_ends_at)
     VALUES ('review-onboard-sub', ${q(onboardUid)}, 'monthly', 'active', ${q(PERIOD_END_30)})`,
  ];
}

function buildReviewSessions(coachUid: string, consumerUid: string): string[] {
  return [
    `INSERT OR REPLACE INTO coach_meeting_cadences (id, coach_id, client_id, cadence, next_session_at)
     VALUES ('demo-${REVIEW_CLIENT_KEY}-cad', ${q(coachUid)}, ${q(consumerUid)}, 'monthly', ${q(daysAheadISO(12))})`,
  ];
}

function buildReviewCleanup(consumerUid: string, coachUid: string, onboardUid: string): { core: string[]; ledger: string[]; sessions: string[] } {
  const u = q(consumerUid);
  const core = [
    `DELETE FROM subscriptions WHERE user_id = ${q(onboardUid)}`,
    `DELETE FROM profiles WHERE id = ${q(onboardUid)}`,
    `DELETE FROM budget_setup WHERE user_id = ${u}`,
    `DELETE FROM budgets WHERE user_id = ${u}`,
    `DELETE FROM goals WHERE user_id = ${u}`,
    `DELETE FROM debts WHERE user_id = ${u}`,
    `DELETE FROM net_worth_snapshots WHERE user_id = ${u}`,
    `DELETE FROM budget_health_scores WHERE user_id = ${u}`,
    `DELETE FROM categories WHERE user_id = ${u}`,
    `DELETE FROM accounts WHERE user_id = ${u}`,
    `DELETE FROM plaid_items WHERE user_id = ${u}`,
    `DELETE FROM subscriptions WHERE user_id = ${u}`,
    `DELETE FROM coach_connections WHERE coach_id = ${q(coachUid)}`,
    `DELETE FROM profiles WHERE id = ${u}`,
    `DELETE FROM coach_subscriptions WHERE coach_id = ${q(coachUid)}`,
    `DELETE FROM coach_profiles WHERE id = ${q(coachUid)}`,
    `DELETE FROM profiles WHERE id = ${q(coachUid)}`,
  ];
  const ledger = [`DELETE FROM transactions WHERE user_id = ${u}`];
  const sessions = [`DELETE FROM coach_meeting_cadences WHERE coach_id = ${q(coachUid)}`];
  return { core, ledger, sessions };
}

// ── clean ──────────────────────────────────────────────────────────────────--
function buildCleanup(coachId: string): { core: string[]; ledger: string[]; sessions: string[] } {
  const uids = CLIENTS.map((c) => `'demo-client-${c.key}'`).join(",");
  const core = [
    `DELETE FROM budget_setup WHERE user_id IN (${uids})`,
    `DELETE FROM budgets WHERE user_id IN (${uids})`,
    `DELETE FROM goals WHERE user_id IN (${uids})`,
    `DELETE FROM debts WHERE user_id IN (${uids})`,
    `DELETE FROM net_worth_snapshots WHERE user_id IN (${uids})`,
    `DELETE FROM budget_health_scores WHERE user_id IN (${uids})`,
    `DELETE FROM categories WHERE user_id IN (${uids})`,
    `DELETE FROM accounts WHERE user_id IN (${uids})`,
    `DELETE FROM plaid_items WHERE user_id IN (${uids})`,
    `DELETE FROM subscriptions WHERE user_id IN (${uids})`,
    `DELETE FROM coach_connections WHERE coach_id = ${q(coachId)}`,
    `DELETE FROM profiles WHERE id IN (${uids})`,
    `DELETE FROM coach_subscriptions WHERE coach_id = ${q(coachId)}`,
    `DELETE FROM coach_profiles WHERE id = ${q(coachId)}`,
    // leave the coach profiles row? remove role/profile too:
    `DELETE FROM profiles WHERE id = ${q(coachId)}`,
  ];
  const ledger = [`DELETE FROM transactions WHERE user_id IN (${uids})`];
  const sessions = [`DELETE FROM coach_meeting_cadences WHERE coach_id = ${q(coachId)}`];
  return { core, ledger, sessions };
}

// Create an auth user with a password (or, if it already exists, reset the
// password so the known review creds always work) and return its UUID.
async function ensureUser(
  admin: AdminClient,
  email: string,
  password: string,
): Promise<string> {
  const { data: created, error } = await admin.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
  });
  if (!error) return created.user.id;
  if (!/already|registered/i.test(error.message)) {
    throw new Error(`Failed to create user ${email}: ${error.message}`);
  }
  const { data: list } = await admin.auth.admin.listUsers();
  const existing = list?.users.find((u) => u.email === email);
  if (!existing) throw new Error(`User ${email} not found after 'already registered'.`);
  await admin.auth.admin.updateUserById(existing.id, { password });
  return existing.id;
}

// ── main ─────────────────────────────────────────────────────────────────────
async function main() {
  console.log(`\n[seed-demo] Target: ${PROD ? "PROD ⚠️" : "DEV"} (${SUPABASE_URL})`);
  console.log(`[seed-demo] Coach email: ${COACH_EMAIL}\n`);

  TMP_DIR = path.join(os.tmpdir(), "seed-demo");
  fs.mkdirSync(TMP_DIR, { recursive: true });

  const admin = createAdmin();

  // ── Review mode: password consumer + connected coach (App-review login +
  //    Maestro screenshot flows). Distinct from the sales demo below.
  if (REVIEW) {
    if (!REVIEW_PASSWORD) {
      console.error(
        "[seed-demo] REVIEW_PASSWORD is required for --review — it sets the login\n" +
        "password for both review accounts. e.g. REVIEW_PASSWORD=... npm run seed:review",
      );
      process.exit(1);
    }
    const consumerUid = await ensureUser(admin, REVIEW_CONSUMER_EMAIL, REVIEW_PASSWORD);
    const coachUid = await ensureUser(admin, REVIEW_COACH_EMAIL, REVIEW_PASSWORD);
    const onboardUid = await ensureUser(admin, REVIEW_ONBOARD_EMAIL, REVIEW_PASSWORD);
    console.log(`[seed-demo] Review consumer: ${consumerUid}`);
    console.log(`[seed-demo] Review coach:    ${coachUid}`);
    console.log(`[seed-demo] Review onboard:  ${onboardUid}`);

    if (CLEAN) {
      console.log("\n[seed-demo] --review --clean: removing review rows...");
      const { core, ledger, sessions } = buildReviewCleanup(consumerUid, coachUid, onboardUid);
      execSql(DB_LEDGER, "clean-review-ledger", ledger, false);
      execSql(DB_SESSIONS, "clean-review-sessions", sessions, false);
      execSql(DB_CORE, "clean-review-core", core, false);
      console.log("\n[seed-demo] Review clean complete. (Supabase auth users left intact.)\n");
      return;
    }

    console.log("\n[seed-demo] Seeding review accounts...");
    execSql(DB_CORE, "review-core", buildReviewCore(consumerUid, coachUid), true);
    execSql(DB_LEDGER, "review-ledger", buildReviewLedger(consumerUid), true);
    execSql(DB_CORE, "review-bonus", buildReviewBonus(consumerUid), false);
    execSql(DB_SESSIONS, "review-sessions", buildReviewSessions(coachUid, consumerUid), false);
    execSql(DB_CORE, "review-onboard", buildReviewOnboardCore(onboardUid), true);

    console.log("\n────────────────────────────────────────────────────────────");
    console.log(" REVIEW ACCOUNTS READY (email + password login)");
    console.log("────────────────────────────────────────────────────────────");
    console.log(` Consumer:  ${REVIEW_CONSUMER_EMAIL}  /  <REVIEW_PASSWORD>`);
    console.log(`            "${REVIEW_CONSUMER_NAME}" — onboarding-complete, active sub, full data`);
    console.log(` Coach:     ${REVIEW_COACH_EMAIL}  /  <REVIEW_PASSWORD>`);
    console.log(`            connected to the consumer (shows 1 client on the roster)`);
    console.log(` Onboard:   ${REVIEW_ONBOARD_EMAIL}  /  <REVIEW_PASSWORD>`);
    console.log(`            un-onboarded — lands on /onboarding/welcome (shots 7–8)`);
    console.log("\n Use these for the Play 'App access' reviewer note and the");
    console.log(" .maestro screenshot flows (-e REVIEW_EMAIL=... -e REVIEW_PASSWORD=...).");
    console.log(" Re-run with --review --clean to remove the review data.");
    console.log("────────────────────────────────────────────────────────────\n");
    return;
  }

  // Resolve (or create) the coach auth user.
  let coachId: string;
  const { data: created, error: createErr } = await admin.auth.admin.createUser({
    email: COACH_EMAIL,
    email_confirm: true,
  });
  if (createErr) {
    if (!createErr.message.toLowerCase().includes("already") && !createErr.message.toLowerCase().includes("registered")) {
      throw new Error(`Failed to create coach user: ${createErr.message}`);
    }
    const { data: list } = await admin.auth.admin.listUsers();
    const existing = list?.users.find((u) => u.email === COACH_EMAIL);
    if (!existing) throw new Error(`Coach user ${COACH_EMAIL} not found after 'already registered'.`);
    coachId = existing.id;
    console.log(`[seed-demo] Coach auth user exists: ${coachId}`);
  } else {
    coachId = created.user.id;
    console.log(`[seed-demo] Coach auth user created: ${coachId}`);
  }

  if (CLEAN) {
    console.log("\n[seed-demo] --clean: removing demo rows...");
    const { core, ledger, sessions } = buildCleanup(coachId);
    execSql(DB_LEDGER, "clean-ledger", ledger, false);
    execSql(DB_SESSIONS, "clean-sessions", sessions, false);
    execSql(DB_CORE, "clean-core", core, false);
    console.log("\n[seed-demo] Clean complete. (Supabase coach auth user left intact.)\n");
    return;
  }

  console.log("\n[seed-demo] Seeding D1...");
  execSql(DB_CORE, "core-required", buildCoreRequired(coachId), true);
  execSql(DB_LEDGER, "ledger", buildLedger(), true);
  execSql(DB_CORE, "core-bonus", buildCoreBonus(), false);
  execSql(DB_SESSIONS, "sessions", buildSessions(coachId), false);

  // Magic-link login (sidesteps the dev login-form hydration bug entirely).
  let link = "";
  try {
    const { data, error } = await admin.auth.admin.generateLink({
      type: "magiclink",
      email: COACH_EMAIL,
      options: { redirectTo: `${BASE_URL}/auth/callback` },
    });
    if (error) throw error;
    link = data.properties?.action_link ?? "";
  } catch (e) {
    console.warn(`[seed-demo] Could not generate magic link: ${(e as Error).message}`);
  }

  console.log("\n────────────────────────────────────────────────────────────");
  console.log(" DEMO READY");
  console.log("────────────────────────────────────────────────────────────");
  console.log(` Coach:        Jordan Avery  (${COACH_EMAIL})`);
  console.log(` Coach code:   MIC-DEMO01`);
  console.log(` Clients:      ${CLIENTS.map((c) => c.name).join(", ")}`);
  console.log(` Dashboard:    ${BASE_URL}/coach`);
  console.log(` Client view:  ${BASE_URL}/coach/clients/demo-client-henderson`);
  if (link) {
    console.log("\n One-click login (no password / no email needed):");
    console.log(` ${link}`);
  } else {
    console.log(`\n Log in with a magic link sent to ${COACH_EMAIL}.`);
  }
  console.log("\n Re-run with --clean to remove all demo data.");
  console.log("────────────────────────────────────────────────────────────\n");
}

main().catch((e) => {
  console.error("\n[seed-demo] FAILED:", (e as Error).message);
  process.exit(1);
});
