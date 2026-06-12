"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { createAdminClient } from "@/lib/auth/admin";
import { encryptNote } from "@/lib/encryption";
import { auditAction } from "@/lib/audit";
import { toUserMessage } from "@/lib/errors";
import { requireRequestUser } from "@/lib/auth/request-user";
import { invalidateProfileCache } from "@/lib/subscription";
import { resolveGoalCurrentCents } from "@/lib/goals";
import { uuid as uuidSchema } from "@/schemas/primitives";
import { isAssetAccount, isLiabilityAccount } from "@/schemas/domain/account";
import { openWriteSession, flushBookmark } from "@/lib/db/server-session";
import { ledgerForUser } from "@/lib/db/ledger";
import { getDbs, log } from "./shared";

// ── Coaching Notes (admin only) ───────────────────────────────────────────────

export async function updateCoachingNotes(clientId: string, notes: string) {
  if (!uuidSchema.safeParse(clientId).success) return { error: "Invalid id" };
  if (!z.string().max(10000).safeParse(notes).success) return { error: "Notes too long" };

  const user = await requireRequestUser();
  const { core } = await getDbs();

  const profile = await core
    .prepare("SELECT role FROM profiles WHERE id = ? LIMIT 1")
    .bind(user.id)
    .first<{ role: string }>();
  if (profile?.role !== "admin") return { error: "Unauthorized" };

  const stored = notes ? encryptNote(notes) : null;

  try {
    await core
      .prepare("UPDATE profiles SET coaching_notes = ? WHERE id = ?")
      .bind(stored, clientId)
      .run();
  } catch (err) {
    return { error: toUserMessage(err) };
  }
  await flushBookmark(core);
  revalidatePath(`/admin/clients/${clientId}`);
  return {};
}

// ── Summary Email ─────────────────────────────────────────────────────────────

export async function sendSummaryEmail(clientId: string) {
  if (!uuidSchema.safeParse(clientId).success) return { error: "Invalid id" };

  const user = await requireRequestUser();
  const { core, env } = await getDbs();
  const ledger = openWriteSession(ledgerForUser(user.id, env));

  const adminProfile = await core
    .prepare("SELECT role FROM profiles WHERE id = ? LIMIT 1")
    .bind(user.id)
    .first<{ role: string }>();
  if (adminProfile?.role !== "admin") return { error: "Unauthorized" };

  const resendKey = process.env.RESEND_API_KEY;
  if (!resendKey) return { error: "Email service not configured (RESEND_API_KEY missing)" };

  const now = new Date();
  const monthStart = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-01`;
  const monthEnd = new Date(now.getFullYear(), now.getMonth() + 1, 0).toISOString().split("T")[0]!;
  const monthLabel = now.toLocaleDateString("en-US", { month: "long", year: "numeric" });

  const adminClient = createAdminClient();
  const [clientProfile, accountsRes, spendTxnsRes, incomeTxnsRes, budgetsRes, goalsRes, clientUser] =
    await Promise.all([
      core.prepare("SELECT full_name FROM profiles WHERE id = ? LIMIT 1").bind(clientId).first<{ full_name: string | null }>(),
      core.prepare(
        // Disconnected banks excluded so the coach overview totals match
        // what the client sees on their dashboard.
        `SELECT type, subtype, current_balance_cents FROM accounts
         WHERE user_id = ?
           AND (plaid_item_id IS NULL
                OR plaid_item_id NOT IN (
                  SELECT id FROM plaid_items WHERE user_id = ? AND status = 'disconnected'
                ))`,
      ).bind(clientId, clientId)
        .all<{ type: string; subtype: string; current_balance_cents: number }>(),
      ledger
        .prepare(
          `SELECT id, amount_cents, category_id FROM transactions
           WHERE user_id = ? AND date >= ? AND date <= ? AND amount_cents > 0`,
        )
        .bind(clientId, monthStart, monthEnd)
        .all<{ id: string; amount_cents: number; category_id: string | null }>(),
      ledger
        .prepare(
          `SELECT amount_cents FROM transactions
           WHERE user_id = ? AND date >= ? AND date <= ? AND amount_cents < 0`,
        )
        .bind(clientId, monthStart, monthEnd)
        .all<{ amount_cents: number }>(),
      core.prepare("SELECT amount_cents FROM budgets WHERE user_id = ? AND month = ?")
        .bind(clientId, monthStart)
        .all<{ amount_cents: number }>(),
      core.prepare(
        `SELECT g.name, g.target_amount_cents, g.current_amount_cents,
                g.account_id, g.starting_balance_cents,
                a.current_balance_cents AS account_balance_cents
         FROM goals g
         LEFT JOIN accounts a ON a.id = g.account_id
         WHERE g.user_id = ? AND g.status = 'active' LIMIT 3`,
      ).bind(clientId).all<{ name: string; target_amount_cents: number; current_amount_cents: number; account_id: string | null; starting_balance_cents: number | null; account_balance_cents: number | null }>(),
      adminClient.auth.admin.getUserById(clientId).catch(() => ({ data: null })),
    ]);

  const accounts = accountsRes.results ?? [];
  const spendTxns = spendTxnsRes.results ?? [];
  const incomeTxns = incomeTxnsRes.results ?? [];
  const budgets = budgetsRes.results ?? [];
  const goals = goalsRes.results ?? [];

  // Hydrate category names from compound-core in one query.
  const catIds = Array.from(new Set(spendTxns.map((t) => t.category_id).filter((x): x is string => !!x)));
  const catMap = new Map<string, string>();
  if (catIds.length > 0) {
    const ph = catIds.map(() => "?").join(",");
    const catRes = await core
      .prepare(`SELECT id, name FROM categories WHERE id IN (${ph})`)
      .bind(...catIds)
      .all<{ id: string; name: string }>();
    for (const c of catRes.results ?? []) catMap.set(c.id, c.name);
  }

  const clientEmail = (clientUser as { user?: { email?: string } } | null)?.user?.email;
  if (!clientEmail) return { error: "Could not find client email" };

  const fmt = (c: number) => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(c / 100);

  const totalAssets = accounts.filter((a) => isAssetAccount(a.type, a.subtype)).reduce((s, a) => s + a.current_balance_cents, 0);
  const totalDebt   = accounts.filter((a) => isLiabilityAccount(a.type)).reduce((s, a) => s + Math.abs(a.current_balance_cents), 0);
  const netWorth    = totalAssets - totalDebt;
  const totalSpent  = spendTxns.reduce((s, t) => s + t.amount_cents, 0);
  const totalIncome = incomeTxns.reduce((s, t) => s + Math.abs(t.amount_cents), 0);
  const totalBudgeted = budgets.reduce((s, b) => s + b.amount_cents, 0);

  const catSpend: Record<string, { name: string; total: number }> = {};
  for (const t of spendTxns) {
    if (!t.category_id) continue;
    const name = catMap.get(t.category_id);
    if (!name) continue;
    catSpend[t.category_id] = { name, total: (catSpend[t.category_id]?.total ?? 0) + t.amount_cents };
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
<body style="font-family: -apple-system, sans-serif; max-width: 560px; margin: 0 auto; padding: 24px; color: #11281F;">
  <div style="background: #0E5A41; border-radius: 16px; padding: 28px; margin-bottom: 24px; color: white;">
    <p style="margin: 0 0 4px; font-size: 11px; text-transform: uppercase; letter-spacing: 0.1em; color: rgba(255,255,255,0.6);">Make It Compound · ${monthLabel}</p>
    <p style="margin: 0 0 8px; font-size: 14px; color: rgba(255,255,255,0.8);">Hi ${firstName},</p>
    <h1 style="margin: 0; font-size: 28px; font-weight: 700;">Net Worth: ${fmt(netWorth)}</h1>
    <div style="display: flex; gap: 24px; margin-top: 16px; font-size: 13px;">
      <span style="color: rgba(255,255,255,0.7);">Assets: <strong style="color:white">${fmt(totalAssets)}</strong></span>
      <span style="color: rgba(255,255,255,0.7);">Debt: <strong style="color:white">${fmt(totalDebt)}</strong></span>
    </div>
  </div>

  <div style="background: #F4FAF6; border-radius: 12px; padding: 20px; margin-bottom: 16px;">
    <p style="margin: 0 0 12px; font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.1em; color: #5B7567;">Budget · ${monthLabel}</p>
    <p style="margin: 0 0 8px; font-size: 14px;">${budgetStatus}</p>
    <p style="margin: 0; font-size: 13px; color: #5B7567;">Income received: <strong style="color: #0E5A41">${fmt(totalIncome)}</strong> · Spent: <strong>${fmt(totalSpent)}</strong></p>
  </div>

  ${topCats.length > 0 ? `
  <div style="background: #F4FAF6; border-radius: 12px; padding: 20px; margin-bottom: 16px;">
    <p style="margin: 0 0 12px; font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.1em; color: #5B7567;">Top spending</p>
    ${topCats.map(c => `<p style="margin: 0 0 6px; font-size: 14px; display: flex; justify-content: space-between;"><span>${c.name}</span><strong>${fmt(c.total)}</strong></p>`).join("")}
  </div>` : ""}

  ${goals.length > 0 ? `
  <div style="background: #F4FAF6; border-radius: 12px; padding: 20px; margin-bottom: 24px;">
    <p style="margin: 0 0 12px; font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.1em; color: #5B7567;">Goals</p>
    ${goals.map(g => {
      const currentCents = resolveGoalCurrentCents({
        accountId:            g.account_id,
        startingBalanceCents: g.starting_balance_cents,
        accountBalanceCents:  g.account_balance_cents,
        currentAmountCents:   g.current_amount_cents,
      });
      const pct = g.target_amount_cents > 0 ? Math.min(Math.round((currentCents / g.target_amount_cents) * 100), 100) : 0;
      return `<p style="margin: 0 0 6px; font-size: 14px;">${g.name}: <strong>${fmt(currentCents)}</strong> / ${fmt(g.target_amount_cents)} <span style="color: #5B7567">(${pct}%)</span></p>`;
    }).join("")}
  </div>` : ""}

  <div style="text-align: center; margin-top: 24px;">
    <a href="${process.env.NEXT_PUBLIC_SITE_URL ?? "https://makeitcompound.com"}/app" style="background: #0E5A41; color: white; text-decoration: none; padding: 12px 28px; border-radius: 12px; font-weight: 600; font-size: 14px; display: inline-block;">View your portal →</a>
  </div>
  <p style="text-align: center; font-size: 11px; color: #A8B5AF; margin-top: 20px;">Make It Compound · Financial Coaching</p>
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
    log.error("summary_email_send_failed", { clientId, status: response.status, err });
    const { APP_ERRORS } = await import("@/lib/errors/messages");
    return { error: APP_ERRORS.emailSendFailed };
  }

  // Hash-chained write (raw INSERTs leave row_hash NULL and sit outside the
  // tamper-evident chain — 2026-06-12 audit fix).
  void auditAction({
    userId:       user.id,
    action:       "admin.summary_email_sent",
    resourceType: "client",
    resourceId:   clientId,
    success:      true,
    metadata:     { month: monthLabel },
  });

  return {};
}

// ── Admin: client management ──────────────────────────────────────────────────

async function requireAdmin() {
  const user = await requireRequestUser();
  const { core } = await getDbs();
  const profile = await core
    .prepare("SELECT role FROM profiles WHERE id = ? LIMIT 1")
    .bind(user.id)
    .first<{ role: string }>();
  // Defense-in-depth: role='admin' alone is not enough — the email must
  // also match the single configured ADMIN_EMAIL. Mirrors the page-level
  // gating in /admin/* layouts so the API surface can't be reached by any
  // future or accidental "admin" role assignment.
  const adminEmail = process.env.ADMIN_EMAIL?.toLowerCase();
  const userEmail  = user.email?.toLowerCase();
  if (profile?.role !== "admin" || !adminEmail || userEmail !== adminEmail) {
    throw new Error("Forbidden");
  }
  return { user };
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
  if (!uuidSchema.safeParse(clientId).success) return { error: "Invalid client id" };
  const parsed = adminClientSchema.safeParse(input);
  if (!parsed.success) return { error: "Invalid input" };

  const { user: adminUser } = await requireAdmin();
  const { core, env } = await getDbs();

  const sets: string[] = [];
  const params: unknown[] = [];
  if (input.full_name !== undefined) { sets.push("full_name = ?"); params.push(input.full_name || null); }
  if (input.status !== undefined)    { sets.push("status = ?");    params.push(input.status); }
  if (input.household_size !== undefined) { sets.push("household_size = ?"); params.push(input.household_size); }
  if (input.monthly_income_cents !== undefined) { sets.push("monthly_income_cents = ?"); params.push(input.monthly_income_cents); }
  if (sets.length === 0) return {};
  sets.push("updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')");

  try {
    await core
      .prepare(`UPDATE profiles SET ${sets.join(", ")} WHERE id = ?`)
      .bind(...params, clientId)
      .run();
  } catch (err) {
    return { error: toUserMessage(err) };
  }

  // full_name is a cached profile column — bust the edited client's cache.
  await invalidateProfileCache(env.KV_CACHE, clientId);

  void auditAction({ userId: adminUser.id, action: "admin.update_client", resourceType: "user", resourceId: clientId, success: true });
  await flushBookmark(core);
  revalidatePath(`/admin/clients/${clientId}`);
  revalidatePath("/admin");
  return {};
}

export async function adminDeleteClient(clientId: string) {
  if (!uuidSchema.safeParse(clientId).success) return { error: "Invalid client id" };

  const { user: adminUser } = await requireAdmin();
  const admin = createAdminClient();

  void auditAction({ userId: adminUser.id, action: "admin.delete_client", resourceType: "user", resourceId: clientId, success: false, metadata: { stage: "initiated" } });

  await admin.auth.admin.signOut(clientId, "others");

  const { error } = await admin.auth.admin.deleteUser(clientId);
  if (error) {
    void auditAction({ userId: adminUser.id, action: "admin.delete_client", resourceType: "user", resourceId: clientId, success: false, metadata: { error: "deleteUser failed" } });
    return { error: toUserMessage(error) };
  }

  // Cascade deletes happen at the Supabase Auth level. D1 rows for this user
  // are removed by the FK cascade-on-delete declared in schema/core.sql when
  // we delete from profiles. Do that explicitly here so the D1 state matches.
  try {
    const { core } = await getDbs();
    await core.prepare("DELETE FROM profiles WHERE id = ?").bind(clientId).run();
  } catch {
    /* non-fatal — admin can hand-clean */
  }

  void auditAction({ userId: adminUser.id, action: "admin.delete_client", resourceType: "user", resourceId: clientId, success: true });
  revalidatePath("/admin");
  return {};
}
