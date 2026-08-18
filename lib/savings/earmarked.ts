/**
 * Earmarked wealth-building contributions — the DIRECTION-AWARE sum of money a
 * household actually moved toward savings/investing over a window.
 *
 * The single source of truth for both surfaces that answer "how much did you
 * put away?": the savings-rate breakdown ([[lib/savings/rate]].resolveGrossSavings)
 * and the dashboard rollup ([[lib/wealth-building]].getWealthBuildingTotals).
 * They previously carried two copies of the same aggregation and the same bug;
 * folding them here is what keeps them from drifting (the contract both files
 * already promised in prose).
 *
 * ── Why this is not a plain `SUM(amount_cents) WHERE amount_cents > 0` ───────
 *
 * Plaid convention: positive `amount_cents` = money LEAVING the account the row
 * belongs to. The original implementation summed only positive legs, which was
 * a fix for a real bug — when BOTH legs of a fully-connected internal transfer
 * carry the saving category, a naive signed SUM nets them to $0, so a real
 * $500/mo saved read as 0% saved.
 *
 * But `amount_cents > 0` means "money left SOME account" — it is
 * account-agnostic, and therefore does NOT mean "money moved toward savings".
 * When the DESTINATION is itself a connected account (a linked high-yield
 * savings, a linked brokerage), a WITHDRAWAL out of it is also a positive leg
 * in that account. Tag it with the same saving category the deposits use and it
 * is credited as saving — the exact inverse of the truth.
 *
 * Observed in production: $5,500 pulled out of a linked savings account across
 * two withdrawals was counted as $5,500 SAVED, inflating the household's gross
 * savings rate from ~21% to 28%.
 *
 * ── Why not just exclude savings/investment accounts ─────────────────────────
 *
 * That was tried once and correctly reverted: it deletes legitimate funding
 * legs that merely happen to ORIGINATE in a wealth account — moving cash from a
 * high-yield savings into a brokerage is real investing, and its outflow leg
 * lives in a savings-subtype account. A blanket account-type filter cannot tell
 * that apart from a withdrawal, because both are positive legs in a wealth
 * account. The distinguishing signal is the DESTINATION, not the source.
 *
 * ── The rule ────────────────────────────────────────────────────────────────
 *
 * A positive (outflow) leg in a saving/investing category counts when:
 *
 *   1. Its own account is NOT a wealth account (the ordinary case — money
 *      leaving checking toward savings). Counted unconditionally; no
 *      destination lookup needed, so the common path costs nothing extra.
 *
 *   2. Its own account IS a wealth account, and the destination is ALSO a
 *      wealth account (savings → brokerage: real investing). Destination is
 *      resolved from a `confirmed` row in `transfer_pairs` when one exists,
 *      else from an opposing leg (exact negative amount, ±3 days, different
 *      account) — the same shape `recordPair` enforces, so the fallback finds
 *      what pairing would have. Pairing only began 2026-05-26, so the fallback
 *      is what covers historical rows.
 *
 *   3. Its own account IS a wealth account and NO counterpart can be found.
 *      Counted — we cannot prove it is a withdrawal, and the pre-existing
 *      behaviour was to count it. Fails toward the status quo, never toward
 *      silently zeroing a real transfer.
 *
 * A positive leg out of a wealth account whose counterpart lands in a spending
 * account (checking/credit) is a WITHDRAWAL and is dropped.
 *
 * ── Direct-deposit splits ───────────────────────────────────────────────────
 *
 * Money can also reach savings without ever being a transfer: a paycheck split
 * that deposits straight into a linked savings account. That inflow carries an
 * INCOME category, so it is income (it belongs in the denominator) AND it is
 * saved (it belongs in the numerator). The transfer-shaped aggregation above
 * cannot see it at all — the row is negative and its category is not a
 * transfer.
 *
 * `includeIncomeDeposits` credits those inflows. There is no double-count with
 * the cash surplus: callers subtract the earmarked total from the surplus
 * before crediting it (see `grossSavingsBreakdown`), which is exactly how
 * transfer-funded saving is already handled.
 *
 * KNOWN PROPERTY: this credits ANY income-categorised inflow to a wealth
 * account, which includes interest/dividends posted into the account, not just
 * paycheck splits. That is deliberate — there is no structural signal
 * separating "payroll deposit" from "interest earned" (users tag both with an
 * income category), and matching on the description would be fragile. It is
 * also self-consistent rather than inflationary: the same dollars are already
 * in the rate's DENOMINATOR as income, so crediting them as saved says "income
 * you kept", which is what the rate measures. Without it those dollars would
 * raise income while nothing raised savings, understating the rate. If a future
 * change wants yield excluded, it needs a real signal (a `kind='interest'`
 * income variant), not a name match.
 *
 * WITHDRAWALS ARE NOT NETTED OUT. This measures money moved TOWARD savings, not
 * the change in savings balances — a household that saves $500 and later spends
 * $200 of it still saved $500 this window. Dropping mis-tagged withdrawals (the
 * rule above) is not the same as subtracting them.
 */

import type { CompoundEnv } from "@/lib/db/env";
import { ledgerForUser } from "@/lib/db/ledger";
import { householdScopeSql, type HouseholdReadScope } from "@/lib/household";

/** Bound on how many wealth-account outflow legs get a destination lookup.
 *  Real households have a handful per window; the cap stops a pathological
 *  account from turning this into an unbounded scan. Legs past the cap keep
 *  rule 3 (counted). */
const MAX_DIRECTION_CHECKS = 200;

/** D1 caps bound parameters at 100 per statement. */
const BIND_CHUNK = 90;

/** Days either side of an outflow to look for its opposing leg. Matches the
 *  heuristic matcher in [[lib/transfers/pairing]] so this fallback and real
 *  pairing agree on what counts as the same transfer. */
const PAIR_WINDOW_DAYS = 3;

export interface EarmarkedTotals {
  savingCents:    number;
  investingCents: number;
}

const EMPTY: EarmarkedTotals = { savingCents: 0, investingCents: 0 };

/**
 * Accounts that HOLD wealth rather than fund spending from it. Money arriving
 * here is saved; money leaving here toward a spending account is a withdrawal.
 *
 * `depository/checking` is deliberately NOT wealth — it is the funding side.
 * Credit/loan are never wealth. `other` subtypes on a depository (e.g. an HSA
 * cash account) are treated as wealth: they hold, they don't fund.
 */
export function isWealthAccount(type: string, subtype: string): boolean {
  if (type === "investment") return true;
  if (type === "depository") return subtype !== "checking";
  return false;
}

interface AccountRow { id: string; type: string; subtype: string }
interface LegRow {
  id:           string;
  account_id:   string;
  category_id:  string | null;
  amount_cents: number;
  date:         string;
}

function shiftDate(day: string, deltaDays: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + deltaDays);
  return d.toISOString().slice(0, 10);
}

/**
 * Sum the household's earmarked saving + investing contributions over
 * [start, end], direction-aware.
 *
 * `roleById` maps category id → 'saving' | 'investing'. `end` is inclusive and
 * optional (open-ended window). `excludePending` mirrors each caller's existing
 * behaviour — the rate resolver counts pendings, the dashboard rollup does not.
 */
export async function sumEarmarkedContributions(opts: {
  userId:                string;
  env:                   CompoundEnv;
  scope:                 HouseholdReadScope;
  roleById:              Map<string, string>;
  start:                 string;
  end?:                  string | null;
  excludePending?:       boolean;
  /** Credit paycheck splits deposited straight into a wealth account. */
  includeIncomeDeposits?: boolean;
}): Promise<EarmarkedTotals> {
  const { userId, env, scope, roleById, start, end, excludePending, includeIncomeDeposits } = opts;
  if (roleById.size === 0 && !includeIncomeDeposits) return EMPTY;

  const ledger = ledgerForUser(userId, env);

  // ── 1. Candidate outflow legs in saving/investing categories ──────────────
  let legs: LegRow[] = [];
  if (roleById.size > 0) {
    const sc = householdScopeSql(scope, "user_id");
    const ids = [...roleById.keys()];
    const ph = ids.map(() => "?").join(",");
    const endSql = end ? " AND date <= ?" : "";
    const pendingSql = excludePending ? " AND pending = 0" : "";
    const res = await ledger
      .prepare(
        `SELECT id, account_id, category_id, amount_cents, date FROM transactions
         WHERE ${sc.whereClause} AND date >= ?${endSql} AND amount_cents > 0${pendingSql}
           AND category_id IN (${ph})`,
      )
      .bind(...sc.binds, start, ...(end ? [end] : []), ...ids)
      .all<LegRow>();
    legs = res.results ?? [];
  }

  // ── 2. Classify the accounts those legs live in ───────────────────────────
  const accounts = await loadAccountRoles(scope, env);

  const needsCheck: LegRow[] = [];
  let savingCents = 0;
  let investingCents = 0;

  const credit = (categoryId: string | null, cents: number) => {
    const role = categoryId ? roleById.get(categoryId) : undefined;
    if (role === "investing") investingCents += cents;
    else if (role === "saving") savingCents += cents;
  };

  for (const leg of legs) {
    const acct = accounts.get(leg.account_id);
    // Rule 1 — funding leg out of a spending account. The ordinary case.
    if (!acct || !isWealthAccount(acct.type, acct.subtype)) {
      credit(leg.category_id, leg.amount_cents);
      continue;
    }
    // Rules 2/3 — leaving a wealth account; the destination decides.
    if (needsCheck.length < MAX_DIRECTION_CHECKS) needsCheck.push(leg);
    else credit(leg.category_id, leg.amount_cents); // past the cap → status quo
  }

  if (needsCheck.length > 0) {
    const destinations = await resolveDestinations(needsCheck, userId, env, scope);
    for (const leg of needsCheck) {
      const destAccountId = destinations.get(leg.id);
      if (destAccountId === undefined) {
        credit(leg.category_id, leg.amount_cents); // rule 3 — unknown, count it
        continue;
      }
      const dest = accounts.get(destAccountId);
      // rule 2 — count only when the money landed somewhere that holds wealth.
      if (dest && isWealthAccount(dest.type, dest.subtype)) {
        credit(leg.category_id, leg.amount_cents);
      }
      // else: withdrawal into a spending account — dropped.
    }
  }

  // ── 3. Paycheck splits deposited straight into a wealth account ───────────
  if (includeIncomeDeposits) {
    const deposits = await sumIncomeDepositsIntoWealth(
      { userId, env, scope, start, end, excludePending }, accounts,
    );
    savingCents += deposits.savingCents;
    investingCents += deposits.investingCents;
  }

  return { savingCents, investingCents };
}

/** Household account id → type/subtype. */
async function loadAccountRoles(
  scope: HouseholdReadScope,
  env:   CompoundEnv,
): Promise<Map<string, AccountRow>> {
  const sc = householdScopeSql(scope, "user_id");
  const { results } = await env.DB_CORE
    .prepare(`SELECT id, type, subtype FROM accounts WHERE ${sc.whereClause}`)
    .bind(...sc.binds)
    .all<AccountRow>();
  return new Map((results ?? []).map((a) => [a.id, a]));
}

/**
 * For each leg, the account its money landed in. Confirmed `transfer_pairs`
 * first; an opposing-leg match otherwise. A leg absent from the returned map
 * has no discoverable counterpart (rule 3).
 */
async function resolveDestinations(
  legs:   LegRow[],
  userId: string,
  env:    CompoundEnv,
  scope:  HouseholdReadScope,
): Promise<Map<string, string>> {
  const ledger = ledgerForUser(userId, env);
  const out = new Map<string, string>();

  // ── Confirmed pairs ───────────────────────────────────────────────────────
  const legIds = legs.map((l) => l.id);
  const inflowByOutflow = new Map<string, string>();
  for (let i = 0; i < legIds.length; i += BIND_CHUNK) {
    const chunk = legIds.slice(i, i + BIND_CHUNK);
    const ph = chunk.map(() => "?").join(",");
    const { results } = await ledger
      .prepare(
        `SELECT outflow_txn_id, inflow_txn_id FROM transfer_pairs
         WHERE status = 'confirmed' AND outflow_txn_id IN (${ph})`,
      )
      .bind(...chunk)
      .all<{ outflow_txn_id: string | null; inflow_txn_id: string | null }>();
    for (const r of results ?? []) {
      if (r.outflow_txn_id && r.inflow_txn_id) inflowByOutflow.set(r.outflow_txn_id, r.inflow_txn_id);
    }
  }

  const pairedInflowIds = [...new Set(inflowByOutflow.values())];
  const accountByTxnId = new Map<string, string>();
  for (let i = 0; i < pairedInflowIds.length; i += BIND_CHUNK) {
    const chunk = pairedInflowIds.slice(i, i + BIND_CHUNK);
    const ph = chunk.map(() => "?").join(",");
    const { results } = await ledger
      .prepare(`SELECT id, account_id FROM transactions WHERE id IN (${ph})`)
      .bind(...chunk)
      .all<{ id: string; account_id: string }>();
    for (const r of results ?? []) accountByTxnId.set(r.id, r.account_id);
  }

  const unresolved: LegRow[] = [];
  for (const leg of legs) {
    const inflowId = inflowByOutflow.get(leg.id);
    const acct = inflowId ? accountByTxnId.get(inflowId) : undefined;
    if (acct) out.set(leg.id, acct);
    else unresolved.push(leg);
  }
  if (unresolved.length === 0) return out;

  // ── Opposing-leg fallback (covers rows predating transfer pairing) ────────
  // One bounded scan: the exact negative amounts, over the candidates' date
  // span widened by the pair window. Matched in TS so the ±3-day and
  // different-account constraints stay readable.
  const amounts = [...new Set(unresolved.map((l) => -l.amount_cents))];
  const dates = unresolved.map((l) => l.date).sort();
  const from = shiftDate(dates[0]!, -PAIR_WINDOW_DAYS);
  const to = shiftDate(dates[dates.length - 1]!, PAIR_WINDOW_DAYS);

  const candidates: LegRow[] = [];
  const sc = householdScopeSql(scope, "user_id");
  for (let i = 0; i < amounts.length; i += BIND_CHUNK) {
    const chunk = amounts.slice(i, i + BIND_CHUNK);
    const ph = chunk.map(() => "?").join(",");
    const { results } = await ledger
      .prepare(
        `SELECT id, account_id, category_id, amount_cents, date FROM transactions
         WHERE ${sc.whereClause} AND date >= ? AND date <= ? AND amount_cents IN (${ph})`,
      )
      .bind(...sc.binds, from, to, ...chunk)
      .all<LegRow>();
    candidates.push(...(results ?? []));
  }

  for (const leg of unresolved) {
    const match = candidates.find(
      (c) =>
        c.amount_cents === -leg.amount_cents &&
        c.account_id !== leg.account_id &&
        Math.abs(Date.parse(`${c.date}T00:00:00Z`) - Date.parse(`${leg.date}T00:00:00Z`)) <=
          PAIR_WINDOW_DAYS * 86_400_000,
    );
    if (match) out.set(leg.id, match.account_id);
  }

  return out;
}

/**
 * Income landing directly in a wealth account — a paycheck direct-deposit
 * split. Bucketed by the DESTINATION account (an investment account makes it
 * investing, anything else saving), since an income category carries no
 * flow_role to key off.
 */
async function sumIncomeDepositsIntoWealth(
  opts: {
    userId:          string;
    env:             CompoundEnv;
    scope:           HouseholdReadScope;
    start:           string;
    end?:            string | null;
    excludePending?: boolean;
  },
  accounts: Map<string, AccountRow>,
): Promise<EarmarkedTotals> {
  const { userId, env, scope, start, end, excludePending } = opts;

  const wealthIds = [...accounts.values()]
    .filter((a) => isWealthAccount(a.type, a.subtype))
    .map((a) => a.id);
  if (wealthIds.length === 0) return EMPTY;

  const catSc = householdScopeSql(scope, "user_id");
  const { results: incomeCats } = await env.DB_CORE
    .prepare(`SELECT id FROM categories WHERE ${catSc.whereClause} AND is_income = 1 LIMIT 100`)
    .bind(...catSc.binds)
    .all<{ id: string }>();
  const incomeIds = (incomeCats ?? []).map((c) => c.id);
  if (incomeIds.length === 0) return EMPTY;

  const ledger = ledgerForUser(userId, env);
  const sc = householdScopeSql(scope, "user_id");
  const endSql = end ? " AND date <= ?" : "";
  const pendingSql = excludePending ? " AND pending = 0" : "";

  let savingCents = 0;
  let investingCents = 0;

  // Chunk the two IN-lists together against D1's bind cap.
  for (let a = 0; a < wealthIds.length; a += BIND_CHUNK / 2) {
    const acctChunk = wealthIds.slice(a, a + BIND_CHUNK / 2);
    const acctPh = acctChunk.map(() => "?").join(",");
    for (let c = 0; c < incomeIds.length; c += BIND_CHUNK / 2) {
      const catChunk = incomeIds.slice(c, c + BIND_CHUNK / 2);
      const catPh = catChunk.map(() => "?").join(",");
      const { results } = await ledger
        .prepare(
          // amount_cents < 0 = money ARRIVING in the account (Plaid convention).
          `SELECT account_id, SUM(-amount_cents) AS cents FROM transactions
           WHERE ${sc.whereClause} AND date >= ?${endSql} AND amount_cents < 0${pendingSql}
             AND account_id IN (${acctPh}) AND category_id IN (${catPh})
           GROUP BY account_id`,
        )
        .bind(...sc.binds, start, ...(end ? [end] : []), ...acctChunk, ...catChunk)
        .all<{ account_id: string; cents: number }>();
      for (const r of results ?? []) {
        const acct = accounts.get(r.account_id);
        if (acct?.type === "investment") investingCents += Math.max(0, r.cents);
        else savingCents += Math.max(0, r.cents);
      }
    }
  }

  return { savingCents, investingCents };
}
