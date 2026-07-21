"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getEnvAsync } from "@/lib/cf-context";
import { auditAction } from "@/lib/audit";
import { detectUnauthorizedAccess } from "@/lib/anomaly";
import { toUserMessage } from "@/lib/errors";
import { requireRequestUser } from "@/lib/auth/request-user";
import { getHouseholdKey } from "@/lib/household";
import { invalidateAccountsForUser } from "@/lib/accounts-cache";
import { invalidateRecurringCaches } from "@/lib/recurring";
import { encryptHomeValueAddress } from "@/lib/encryption";
import { uuid as uuidSchema } from "@/schemas/primitives";
import { TAX_TREATMENTS } from "@/schemas/domain/account";
import { openWriteSession, flushBookmark } from "@/lib/db/server-session";
import { ledgerForUser } from "@/lib/db/ledger";
import {
  dbCreateAccount, dbRenameAccount, dbUpdateAccount, dbDeleteAccount,
  dbDeleteAccountTransactions, dbUpsertNetWorthSnapshot,
} from "@/lib/mutations";
import { getDbs } from "./shared";

// ── Net Worth Snapshots ───────────────────────────────────────────────────────

const netWorthSnapshotSchema = z.object({
  net_worth_cents: z.number().int().min(-1_000_000_000_00).max(1_000_000_000_00),
  assets_cents:    z.number().int().min(0).max(1_000_000_000_00),
  debts_cents:     z.number().int().min(0).max(1_000_000_000_00),
});

export async function upsertNetWorthSnapshot(net_worth_cents: number, assets_cents: number, debts_cents: number) {
  const parsed = netWorthSnapshotSchema.safeParse({ net_worth_cents, assets_cents, debts_cents });
  if (!parsed.success) return { error: "Invalid snapshot values" };
  const user = await requireRequestUser();
  const { core } = await getDbs();

  try {
    await dbUpsertNetWorthSnapshot(
      core as unknown as Parameters<typeof dbUpsertNetWorthSnapshot>[0],
      user.id,
      {
        netWorthCents: net_worth_cents,
        assetsCents:   assets_cents,
        debtsCents:    debts_cents,
      },
    );
  } catch (err) {
    return { error: toUserMessage(err) };
  }
  await flushBookmark(core);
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
  /** Optional plain street address for a property account (home). Stored
   *  encrypted; ignored for non-property accounts. Editable independent of the
   *  AVM auto-valuation link / Plus tier. */
  address?: string;
  /** Tax bucket (migration 0143): '' = untagged (stored NULL). Omitted key =
   *  leave the stored value untouched (forms without the picker). */
  tax_treatment?: string;
};

// The locked "Add account" forms for non-bank kinds (loan/vehicle/other/
// investment, and the home/property AVM flow) hide the Institution / Last-4 /
// Available-balance inputs, so `Object.fromEntries(formData)` omits those keys
// entirely. They must be optional (defaulting to "") or those adds fail Zod
// with "Invalid input". Mirrors the mobile REST route's createSchema.
const accountSchema = z.object({
  name: z.string().min(1).max(100),
  institution_name: z.string().max(100).optional().default(""),
  mask: z.string().max(10).optional().default(""),
  type: z.string().max(50),
  subtype: z.string().max(50),
  current_balance: z.string().regex(/^-?\d*\.?\d{0,2}$/),
  available_balance: z.string().regex(/^-?\d*\.?\d{0,2}$/).optional().default(""),
  address: z.string().max(250).optional().default(""),
  // Distinguish "picker sent empty" ('' → clear to NULL) from "form has no
  // picker" (undefined → leave untouched) — the dbUpdateAccount touch rule.
  tax_treatment: z.union([z.enum(TAX_TREATMENTS), z.literal("")]).optional(),
});

/** '' → clear (NULL); undefined → leave the column untouched. */
function resolveTaxTreatment(v: string | undefined): string | null | undefined {
  if (v === undefined) return undefined;
  return v === "" ? null : v;
}

/**
 * Resolve the `addressEncrypted` value to pass to the mutation helpers for a
 * given account. Only property accounts carry an address; for everything else
 * we return `undefined` so the column is left untouched. A property with a
 * blank address clears the column (null).
 */
function resolveAddressEncrypted(
  type: string,
  subtype: string,
  address: string,
): string | null | undefined {
  if (!(type === "other" && subtype === "property")) return undefined;
  const trimmed = address.trim();
  return trimmed ? encryptHomeValueAddress(trimmed) : null;
}

export async function createAccount(input: AccountInput) {
  const parsed = accountSchema.safeParse(input);
  if (!parsed.success) return { error: "Invalid input" };
  const data = parsed.data;
  const user = await requireRequestUser();
  const { core, env } = await getDbs();

  let id: string;
  try {
    id = await dbCreateAccount(core as unknown as Parameters<typeof dbCreateAccount>[0], user.id, {
      name:                 data.name,
      institutionName:      data.institution_name,
      mask:                 data.mask,
      type:                 data.type,
      subtype:              data.subtype,
      currentBalanceCents:  Math.round(parseFloat(data.current_balance || "0") * 100),
      availableBalanceCents: data.available_balance ? Math.round(parseFloat(data.available_balance) * 100) : null,
      addressEncrypted:     resolveAddressEncrypted(data.type, data.subtype, data.address),
      taxTreatment:         resolveTaxTreatment(data.tax_treatment),
    });
  } catch (err) {
    return { error: toUserMessage(err) };
  }
  void auditAction({
    userId:       user.id,
    action:       "account.create",
    resourceType: "account",
    resourceId:   id,
    success:      true,
    metadata:     { name: input.name, type: input.type, subtype: input.subtype },
  });
  await invalidateAccountsForUser(user.id, env);
  await flushBookmark(core);
  revalidatePath("/app/accounts");
  return {};
}

/**
 * Rename ONLY — leaves balance/type/subtype untouched. Safe to call on
 * Plaid-linked accounts because the Plaid sync only writes balances, not
 * names. Use this when two Plaid accounts come back with the same default
 * name ("Credit Card" / "Credit Card") and the user wants to disambiguate.
 */
export async function renameAccount(id: string, name: string) {
  if (!uuidSchema.safeParse(id).success) return { error: "Invalid id" };
  const trimmed = name.trim();
  if (!trimmed) return { error: "Name is required" };
  if (trimmed.length > 100) return { error: "Name must be 100 characters or fewer" };

  const user = await requireRequestUser();
  const { core, env } = await getDbs();

  let changes: number;
  try {
    changes = await dbRenameAccount(core as unknown as Parameters<typeof dbRenameAccount>[0], user.id, id, trimmed);
  } catch (err) {
    return { error: toUserMessage(err) };
  }
  if (changes === 0) {
    void detectUnauthorizedAccess({ requestingUserId: user.id, targetResourceId: id, resourceType: "account" });
    return { error: "Account not found" };
  }
  void auditAction({
    userId:       user.id,
    action:       "account.update",
    resourceType: "account",
    resourceId:   id,
    success:      true,
    metadata:     { renamed: true },
  });
  await invalidateAccountsForUser(user.id, env);
  await flushBookmark(core);
  revalidatePath("/app/accounts");
  return {};
}

export async function updateAccount(id: string, input: AccountInput) {
  if (!uuidSchema.safeParse(id).success) return { error: "Invalid id" };
  const parsed = accountSchema.safeParse(input);
  if (!parsed.success) return { error: "Invalid input" };
  const data = parsed.data;
  const user = await requireRequestUser();
  const { core, env } = await getDbs();

  let changes: number;
  try {
    changes = await dbUpdateAccount(core as unknown as Parameters<typeof dbUpdateAccount>[0], user.id, id, {
      name:                 data.name,
      institutionName:      data.institution_name,
      mask:                 data.mask,
      type:                 data.type,
      subtype:              data.subtype,
      currentBalanceCents:  Math.round(parseFloat(data.current_balance || "0") * 100),
      availableBalanceCents: data.available_balance ? Math.round(parseFloat(data.available_balance) * 100) : null,
      addressEncrypted:     resolveAddressEncrypted(data.type, data.subtype, data.address),
      taxTreatment:         resolveTaxTreatment(data.tax_treatment),
    });
  } catch (err) {
    return { error: toUserMessage(err) };
  }
  if (changes === 0) {
    void detectUnauthorizedAccess({ requestingUserId: user.id, targetResourceId: id, resourceType: "account" });
    return { error: "Account not found." };
  }
  void auditAction({
    userId:       user.id,
    action:       "account.update",
    resourceType: "account",
    resourceId:   id,
    success:      true,
    metadata:     { name: input.name, type: input.type, subtype: input.subtype },
  });
  await invalidateAccountsForUser(user.id, env);
  await flushBookmark(core);
  revalidatePath("/app/accounts");
  return {};
}

export async function deleteAccount(id: string) {
  if (!uuidSchema.safeParse(id).success) return { error: "Invalid id" };
  const user = await requireRequestUser();
  const { core, env } = await getDbs();

  const account = await core
    .prepare("SELECT name, type, subtype FROM accounts WHERE id = ? AND user_id = ? LIMIT 1")
    .bind(id, user.id)
    .first<{ name: string; type: string; subtype: string | null }>();

  let changes: number;
  try {
    changes = await dbDeleteAccount(core as unknown as Parameters<typeof dbDeleteAccount>[0], user.id, id);
  } catch (err) {
    void auditAction({ userId: user.id, action: "account.delete", resourceType: "account", resourceId: id, success: false });
    return { error: toUserMessage(err) };
  }
  if (changes === 0) {
    void detectUnauthorizedAccess({ requestingUserId: user.id, targetResourceId: id, resourceType: "account" });
    return { error: "Account not found." };
  }
  // `transactions` live in compound-ledger, not core — deleting the account
  // row above does NOT cascade across DBs. Clear the account's transactions
  // explicitly so "delete account" honors its promise of removing linked
  // transactions instead of orphaning them in the ledger.
  const ledger = openWriteSession(ledgerForUser(user.id, env));
  try {
    await dbDeleteAccountTransactions(
      ledger as unknown as Parameters<typeof dbDeleteAccountTransactions>[0],
      user.id,
      id,
    );
  } catch (err) {
    // The account row is already gone; a ledger failure here leaves orphaned
    // transactions but must not surface as a hard error to the user. Log via
    // audit so the orphan is traceable.
    void auditAction({ userId: user.id, action: "account.delete_transactions", resourceType: "account", resourceId: id, success: false, metadata: { error: toUserMessage(err) } });
  }
  void auditAction({
    userId:       user.id,
    action:       "account.delete",
    resourceType: "account",
    resourceId:   id,
    success:      true,
    metadata:     account ? { name: account.name, type: account.type, subtype: account.subtype } : undefined,
  });
  await invalidateAccountsForUser(user.id, env);
  // Deleting the account purged its transactions from the ledger, so the
  // dashboard-agg (6h) + wealth (1h) caches would otherwise keep counting them.
  await invalidateRecurringCaches(user.id, env);
  await flushBookmark(core);
  revalidatePath("/app/accounts");
  return {};
}

// ── Investment holdings ───────────────────────────────────────────────────────
//
// User-entered fund/stock holdings attached to investment accounts. Drives
// the long-range projection card. No Plaid Investments dependency — shares
// + cost_basis are manual. Symbol is validated and the row is queued for
// FMP metric backfill via ensurePlaceholder.

export type HoldingInput = {
  account_id: string;
  symbol: string;
  shares: string;             // numeric string from the form
  cost_basis: string;         // numeric string, optional
};

const holdingSchema = z.object({
  account_id: z.string().uuid(),
  symbol:     z.string().min(1).max(20).regex(/^[A-Za-z0-9.\-]+$/),
  shares:     z.string().regex(/^\d*\.?\d{0,8}$/),
  cost_basis: z.string().regex(/^-?\d*\.?\d{0,2}$/),
});

export async function upsertHolding(input: HoldingInput) {
  const parsed = holdingSchema.safeParse(input);
  if (!parsed.success) {
    const fieldErrors = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
    return { error: `Invalid input — ${fieldErrors}` };
  }
  const shares = parseFloat(input.shares || "0");
  if (!(shares > 0)) return { error: "Shares must be greater than zero" };

  const user = await requireRequestUser();
  const { core, env } = await getDbs();
  const ledger = openWriteSession(ledgerForUser(user.id, env));

  // Confirm account belongs to user.
  const acct = await core
    .prepare("SELECT id, type FROM accounts WHERE id = ? AND user_id = ?")
    .bind(input.account_id, user.id)
    .first<{ id: string; type: string }>();
  if (!acct) return { error: "Account not found" };
  if (acct.type !== "investment") return { error: "Holdings can only be added to investment accounts" };

  const symbol = input.symbol.toUpperCase().trim();
  const costBasisCents = input.cost_basis
    ? Math.round(parseFloat(input.cost_basis) * 100)
    : null;
  const household = await getHouseholdKey(user.id, env);

  try {
    await ledger
      .prepare(
        `INSERT INTO account_holdings
           (id, user_id, household_id, account_id, symbol, shares, cost_basis_cents)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(account_id, symbol) DO UPDATE SET
           shares           = excluded.shares,
           cost_basis_cents = excluded.cost_basis_cents,
           updated_at       = strftime('%Y-%m-%dT%H:%M:%fZ','now')`,
      )
      .bind(
        crypto.randomUUID(),
        user.id,
        household.householdId,
        input.account_id,
        symbol,
        shares,
        costBasisCents,
      )
      .run();
  } catch (err) {
    return { error: toUserMessage(err) };
  }

  // Queue the symbol for fund-metrics backfill (priority=1 — user-requested),
  // then fetch metrics inline so the projection appears on the next render.
  // If the inline fetch fails, the daily drain cron will retry.
  await ensurePlaceholderForSymbol(symbol, env);
  await fetchAndStoreSymbolMetrics(symbol, env);

  // Now that the latest price is cached, recompute the parent account's
  // balance from sum(shares × price). Account balance auto-tracks holdings.
  await recomputeInvestmentBalance(user.id, input.account_id, env);
  await invalidateAccountsForUser(user.id, env);

  void auditAction({
    userId:       user.id,
    action:       "account.update",
    resourceType: "account",
    resourceId:   input.account_id,
    success:      true,
    metadata:     { holding_symbol: symbol },
  });
  await flushBookmark(ledger);
  revalidatePath("/app/accounts");
  revalidatePath("/app/retirement");
  return {};
}

export async function deleteHolding(id: string) {
  if (!uuidSchema.safeParse(id).success) return { error: "Invalid id" };
  const user = await requireRequestUser();
  const { env } = await getDbs();
  const ledger = openWriteSession(ledgerForUser(user.id, env));
  // Capture account_id BEFORE delete so we can recompute its balance after.
  const row = await ledger
    .prepare("SELECT account_id FROM account_holdings WHERE id = ? AND user_id = ? LIMIT 1")
    .bind(id, user.id)
    .first<{ account_id: string }>();
  if (!row) return { error: "Holding not found" };

  const res = await ledger
    .prepare("DELETE FROM account_holdings WHERE id = ? AND user_id = ?")
    .bind(id, user.id)
    .run();
  if ((res.meta?.changes ?? 0) === 0) return { error: "Holding not found" };

  await recomputeInvestmentBalance(user.id, row.account_id, env);
  await invalidateAccountsForUser(user.id, env);
  await flushBookmark(ledger);
  revalidatePath("/app/accounts");
  revalidatePath("/app/retirement");
  return {};
}

/**
 * Recompute an investment account's `current_balance_cents` from the sum
 * of its holdings × current price. Called after upsertHolding / deleteHolding
 * so the user sees their account balance reflect their positions without
 * manually entering the dollar amount.
 *
 * Holdings whose fund_metrics row has no `latest_price_cents` (Yahoo failed,
 * still pending) fall back to `cost_basis_cents` if available, else are
 * excluded from the sum.
 */
async function recomputeInvestmentBalance(
  userId: string,
  accountId: string,
  env: Awaited<ReturnType<typeof getEnvAsync>>,
): Promise<void> {
  type Row = { symbol: string; shares: number; cost_basis_cents: number | null };
  const { results } = await ledgerForUser(userId, env)
    .prepare(
      `SELECT symbol, shares, cost_basis_cents
       FROM account_holdings
       WHERE user_id = ? AND account_id = ?`,
    )
    .bind(userId, accountId)
    .all<Row>();
  const holdings = results ?? [];

  // Look up cached prices for every symbol in one batch.
  const symbols = Array.from(new Set(holdings.map((h) => h.symbol)));
  let priceBySymbol = new Map<string, number>();
  if (symbols.length > 0) {
    const ph = symbols.map(() => "?").join(",");
    const { results: priceRows } = await env.DB_CACHE
      .prepare(
        `SELECT symbol, latest_price_cents FROM fund_metrics WHERE symbol IN (${ph})`,
      )
      .bind(...symbols)
      .all<{ symbol: string; latest_price_cents: number | null }>();
    priceBySymbol = new Map(
      (priceRows ?? [])
        .filter((r): r is { symbol: string; latest_price_cents: number } => r.latest_price_cents != null)
        .map((r) => [r.symbol, r.latest_price_cents]),
    );
  }

  let totalCents = 0;
  for (const h of holdings) {
    const price = priceBySymbol.get(h.symbol);
    if (price != null) {
      totalCents += Math.round(h.shares * price);
    } else if (h.cost_basis_cents != null) {
      // Cost-basis fallback when current price isn't cached yet
      totalCents += h.cost_basis_cents;
    }
    // else: skip — neither price nor cost basis available
  }

  await env.DB_CORE
    .prepare(
      `UPDATE accounts
         SET current_balance_cents = ?,
             updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
       WHERE id = ? AND user_id = ? AND type = 'investment' AND is_manual = 1`,
    )
    .bind(totalCents, accountId, userId)
    .run()
    .catch(() => undefined);
}

async function ensurePlaceholderForSymbol(
  symbol: string,
  env: Awaited<ReturnType<typeof getEnvAsync>>,
): Promise<void> {
  const { ensurePlaceholder } = await import("@/lib/funds/intelligence");
  await ensurePlaceholder(symbol, env, { priority: 1 });
}

async function fetchAndStoreSymbolMetrics(
  symbol: string,
  env: Awaited<ReturnType<typeof getEnvAsync>>,
): Promise<void> {
  if (!env.FMP_API_KEY) return;
  const { fetchSymbolMetrics } = await import("@/lib/funds/fmp");
  const result = await fetchSymbolMetrics(symbol, env);

  if (result.status === "ok" && result.metrics) {
    const m = result.metrics;
    await env.DB_CACHE
      .prepare(
        `UPDATE fund_metrics SET
           name = COALESCE(?, name),
           asset_type = COALESCE(?, asset_type),
           exchange = COALESCE(?, exchange),
           latest_price_cents = ?,
           cagr_10y_bps = ?,
           stdev_10y_bps = ?,
           fetch_status = 'ok',
           fetch_error = NULL,
           last_refreshed_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'),
           updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
         WHERE symbol = ?`,
      )
      .bind(
        m.name ?? null,
        m.assetType ?? null,
        m.exchange ?? null,
        m.latestPriceCents ?? null,
        m.cagr10yBps ?? null,
        m.stdev10yBps ?? null,
        symbol,
      )
      .run()
      .catch(() => undefined);
  } else if (result.status === "failed") {
    await env.DB_CACHE
      .prepare(
        `UPDATE fund_metrics SET
           fetch_status = 'failed',
           fetch_error = ?,
           updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
         WHERE symbol = ? AND fetch_status = 'pending'`,
      )
      .bind(result.error ?? "unknown", symbol)
      .run()
      .catch(() => undefined);
  }
  // 'rate_limited' / 'disabled' → leave the row pending so the cron retries.
}
