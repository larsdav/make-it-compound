/**
 * Envelope method data layer — envelope_buckets + envelope_ledger +
 * envelope_transaction_mappings (compound-core) and the month-spend
 * aggregation against the ledger DBs.
 *
 * The defining mechanism is the CARRY: each month every envelope starts with
 * `carry_in = prior month's funded + carry_in − netSpend(prior month)`.
 * Strict semantics — a NEGATIVE carry rolls forward (overspend starts the
 * next month in the hole). `carry_out` is never stored; it is always derived
 * from live spend, which makes the snapshot impossible to drift.
 *
 * The roll is LAZY, page-first — there is NO cron. `ensureEnvelopeMonth`
 * materializes the current month's envelope_ledger rows on first read,
 * walking back through skipped months (bounded at ROLL_WALKBACK_MONTHS) so a
 * user who doesn't open the app for a while self-heals. Same pattern + same
 * documented trade as the budgets.rollover_cents backfill (see
 * lib/budget/threshold-alerts.ts header).
 *
 * Cross-DB shape: bucket/ledger/mapping rows live in core; transaction
 * amounts live in the user's ledger DB. No cross-DB JOIN on D1 — fetch both
 * sides and join in JS, mirroring lib/budget-methods/zero-based/setup.ts.
 *
 * Behavioral contract: specs/budget-methods.md §Envelope (Sprint 7).
 */

import type { D1Queryable } from "@/lib/db/server-session";
import type { CompoundEnv } from "@/lib/db/env";
import { ledgerForUser } from "@/lib/db/ledger";
import { getHouseholdReadScope } from "@/lib/household";
import { getCashflowExcludedCategoryIdsForUsers } from "@/lib/categories/system";
import { dbUpsertBudgetSetup } from "@/lib/budget-methods/setup";
import { resolveProfileTakeHomeCents } from "@/lib/budget-methods/income";
import { planStructureReconcile, pruneOrphanMappingTargetsStmts } from "@/lib/budget-methods/structure-reconcile";

/** Lazy-roll back-walk bound: months older than this read as carry_in = 0. */
export const ROLL_WALKBACK_MONTHS = 12;

// D1 binds at most 100 parameters per statement — chunk IN(...) lists with
// headroom for accompanying binds (mirrors lib/budget-methods/mapping.ts's
// IN_CHUNK; that constant isn't exported, so each call site keeps its own).
const MAPPING_ID_CHUNK = 90;

// ── Month math ───────────────────────────────────────────────────────────────

/** Previous YYYY-MM-01 for a YYYY-MM-01 input. */
export function previousMonthStart(monthStart: string): string {
  const [y, m] = monthStart.split("-").map(Number) as [number, number];
  const d = new Date(Date.UTC(y, m - 2, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-01`;
}

/** Next YYYY-MM-01 for a YYYY-MM-01 input. */
export function nextMonthStart(monthStart: string): string {
  const [y, m] = monthStart.split("-").map(Number) as [number, number];
  const d = new Date(Date.UTC(y, m, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-01`;
}

/** Inclusive list of YYYY-MM-01 months from `from` up to but EXCLUDING `to`. */
export function monthRange(from: string, to: string): string[] {
  const out: string[] = [];
  for (let m = from; m < to; m = nextMonthStart(m)) {
    out.push(m);
    if (out.length > 600) break; // corrupt input guard — never loop forever
  }
  return out;
}

// ── envelope_buckets ─────────────────────────────────────────────────────────

export interface EnvelopeBucketRow {
  id: string;
  name: string;
  color: string | null;
  monthlyFundingCents: number;
  sortOrder: number;
}

/** ACTIVE envelopes only — soft-deleted rows are excluded everywhere an
 *  envelope list is shown, summed, or rolled. Alphabetical: envelopes have
 *  no user-facing reorder (sort_order is insertion order only), so every
 *  surface lists them A-Z. */
export async function dbListEnvelopes(
  db: D1Queryable,
  userId: string,
): Promise<EnvelopeBucketRow[]> {
  const { results } = await db
    .prepare(
      `SELECT id, name, color, monthly_funding_cents, sort_order
       FROM envelope_buckets WHERE user_id = ? AND deleted_at IS NULL
       ORDER BY name COLLATE NOCASE ASC`,
    )
    .bind(userId)
    .all<{ id: string; name: string; color: string | null; monthly_funding_cents: number; sort_order: number }>();
  return (results ?? []).map((r) => ({
    id:                  r.id,
    name:                r.name,
    color:               r.color,
    monthlyFundingCents: r.monthly_funding_cents,
    sortOrder:           r.sort_order,
  }));
}

/**
 * Reconciling replace of the user's envelopes in one D1 batch — ONBOARDING
 * ONLY (pre-completion). An incoming envelope whose NAME matches an existing
 * one REUSES that envelope's id (and un-soft-deletes it), so its transaction
 * mappings, carry ledger, mapping rules, and category links all stay bound:
 * transactions "stick" when a user leaves the method and returns (the
 * 2026-06-22 incident — a blind delete+re-insert regenerated bucket ids and
 * orphaned every learned rule/link). Only envelopes the user dropped by name
 * are deleted (their mappings/ledger cascade; their dangling rules/links are
 * pruned). A brand-new user has no existing rows, so this degenerates to a
 * plain insert — first-time onboarding is unchanged.
 *
 * Post-setup edits must still use the soft-delete path, never a re-run of this.
 * Returns the new monthly funding total in cents.
 */
export async function dbReplaceEnvelopes(
  db: D1Queryable,
  userId: string,
  envelopes: Array<{ name: string; color: string | null; monthlyFundingCents: number; sortOrder: number }>,
): Promise<number> {
  // Existing buckets incl. soft-deleted, so a returning user's same-named
  // envelopes reuse their ids rather than minting fresh ones.
  const { results: existing } = await db
    .prepare(`SELECT id, name, deleted_at FROM envelope_buckets WHERE user_id = ?`)
    .bind(userId)
    .all<{ id: string; name: string; deleted_at: string | null }>();

  const plan = planStructureReconcile(
    (existing ?? []).map((r) => ({ id: r.id, name: r.name, deletedAt: r.deleted_at })),
    envelopes.map((e) => e.name),
    () => crypto.randomUUID(),
  );
  const keptIds = plan.assignedIds;
  const reused = new Set(plan.reusedIds);

  const stmts = envelopes.map((e, i) => {
    const id = keptIds[i]!; // one assigned id per incoming envelope, same order
    return reused.has(id)
      ? db
          .prepare(
            `UPDATE envelope_buckets
             SET name = ?, color = ?, monthly_funding_cents = ?, sort_order = ?,
                 deleted_at = NULL, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
             WHERE id = ? AND user_id = ?`,
          )
          .bind(e.name, e.color, e.monthlyFundingCents, e.sortOrder, id, userId)
      : db
          .prepare(
            `INSERT INTO envelope_buckets (id, user_id, name, color, monthly_funding_cents, sort_order)
             VALUES (?, ?, ?, ?, ?, ?)`,
          )
          .bind(id, userId, e.name, e.color, e.monthlyFundingCents, e.sortOrder);
  });

  // Remove dropped envelopes and everything keyed to them. Mappings + ledger
  // cascade on the bucket delete, but we drop them explicitly first (D1 does
  // not enable FK enforcement by default) and prune the now-dangling
  // rules/links so an orphan can never silently linger again.
  const ph = keptIds.map(() => "?").join(",");
  const notInEnv = keptIds.length ? ` AND envelope_id NOT IN (${ph})` : "";
  const notInId = keptIds.length ? ` AND id NOT IN (${ph})` : "";
  stmts.push(
    db.prepare(`DELETE FROM envelope_transaction_mappings WHERE user_id = ?${notInEnv}`).bind(userId, ...keptIds),
    db.prepare(`DELETE FROM envelope_ledger WHERE user_id = ?${notInEnv}`).bind(userId, ...keptIds),
    db.prepare(`DELETE FROM envelope_buckets WHERE user_id = ?${notInId}`).bind(userId, ...keptIds),
    ...pruneOrphanMappingTargetsStmts(db, userId, "envelope", keptIds),
  );

  await db.batch(stmts);
  return envelopes.reduce((sum, e) => sum + e.monthlyFundingCents, 0);
}

/** Insert one envelope post-setup (Gap-13-style edit — never the onboarding
 *  clean replace). The new envelope joins the carry chain at carry_in = 0 on
 *  the next lazy roll; no ledger row is written here. Returns the new id. */
export async function dbInsertEnvelope(
  db: D1Queryable,
  userId: string,
  envelope: { name: string; color: string | null; monthlyFundingCents: number },
): Promise<string> {
  const id = crypto.randomUUID();
  const maxRow = await db
    .prepare(`SELECT COALESCE(MAX(sort_order), -1) AS m FROM envelope_buckets WHERE user_id = ? AND deleted_at IS NULL`)
    .bind(userId)
    .first<{ m: number }>();
  await db
    .prepare(
      `INSERT INTO envelope_buckets (id, user_id, name, color, monthly_funding_cents, sort_order)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .bind(id, userId, envelope.name, envelope.color, envelope.monthlyFundingCents, (maxRow?.m ?? -1) + 1)
    .run();
  return id;
}

/** Patch one ACTIVE envelope post-setup. A funding change affects FUTURE
 *  months only — the current month's envelope_ledger.funded_cents snapshot is
 *  frozen by contract and deliberately not touched. Returns false when the
 *  row doesn't exist for this user or is soft-deleted. */
export async function dbUpdateEnvelope(
  db: D1Queryable,
  userId: string,
  envelopeId: string,
  patch: { name?: string; color?: string | null; monthlyFundingCents?: number },
): Promise<boolean> {
  const sets: string[] = [];
  const binds: unknown[] = [];
  if (patch.name !== undefined)                { sets.push("name = ?");                  binds.push(patch.name); }
  if (patch.color !== undefined)               { sets.push("color = ?");                 binds.push(patch.color); }
  if (patch.monthlyFundingCents !== undefined) { sets.push("monthly_funding_cents = ?"); binds.push(patch.monthlyFundingCents); }
  if (sets.length === 0) return false;
  const result = await db
    .prepare(
      `UPDATE envelope_buckets
       SET ${sets.join(", ")}, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
       WHERE user_id = ? AND id = ? AND deleted_at IS NULL`,
    )
    .bind(...binds, userId, envelopeId)
    .run();
  return (result.meta?.changes ?? 0) > 0;
}

/** Soft delete — ledger rows and mappings are deliberately left in place
 *  ("Archived envelope"). Returns false when the row doesn't exist for this
 *  user or is already deleted. */
export async function dbSoftDeleteEnvelope(
  db: D1Queryable,
  userId: string,
  envelopeId: string,
): Promise<boolean> {
  const result = await db
    .prepare(
      `UPDATE envelope_buckets
       SET deleted_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'),
           updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
       WHERE user_id = ? AND id = ? AND deleted_at IS NULL`,
    )
    .bind(userId, envelopeId)
    .run();
  return (result.meta?.changes ?? 0) > 0;
}

/** Recompute method_data's fast-lookup rollup from the ACTIVE envelope rows
 *  (PYF rule: derived values are recomputed on every save, never trusted
 *  stale). Pass the income when known to keep unfunded_income_cents fresh. */
export async function refreshEnvelopeRollup(
  db: D1Queryable,
  userId: string,
  monthlyIncomeCents?: number | null,
): Promise<{ envelopeCount: number; fundedTotalCents: number }> {
  const row = await db
    .prepare(
      `SELECT COUNT(*) AS n, COALESCE(SUM(monthly_funding_cents), 0) AS funded
       FROM envelope_buckets WHERE user_id = ? AND deleted_at IS NULL`,
    )
    .bind(userId)
    .first<{ n: number; funded: number }>();
  const rollup = { envelopeCount: row?.n ?? 0, fundedTotalCents: row?.funded ?? 0 };

  let income = monthlyIncomeCents;
  if (income === undefined) {
    // Same precedence as the read paths: household-summed profile take-home
    // wins, else the setup's own stored income (lib/budget-methods/income.ts).
    const [profileIncome, setup] = await Promise.all([
      resolveProfileTakeHomeCents(db, userId),
      db
        .prepare(`SELECT monthly_income_cents FROM budget_setup WHERE user_id = ? AND archived_at IS NULL LIMIT 1`)
        .bind(userId)
        .first<{ monthly_income_cents: number | null }>(),
    ]);
    income = profileIncome ?? setup?.monthly_income_cents ?? null;
  }
  await dbUpsertBudgetSetup(db, userId, {
    budgetMethod: "envelope",
    methodData: {
      envelope_count:        rollup.envelopeCount,
      funded_total_cents:    rollup.fundedTotalCents,
      unfunded_income_cents: income === null ? 0 : income - rollup.fundedTotalCents,
    },
  });
  return rollup;
}

// ── Mappings ─────────────────────────────────────────────────────────────────

export type EnvelopeMappingSource = "manual" | "ai" | "rule";

/** Upsert a transaction→envelope mapping. A manual assign replaces any AI row
 *  (unique index on user_id+transaction_id). */
export async function dbUpsertEnvelopeMapping(
  db: D1Queryable,
  userId: string,
  transactionId: string,
  envelopeId: string,
  source: EnvelopeMappingSource,
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO envelope_transaction_mappings (id, user_id, transaction_id, envelope_id, source)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(user_id, transaction_id) DO UPDATE SET
         envelope_id = excluded.envelope_id,
         source      = excluded.source`,
    )
    .bind(crypto.randomUUID(), userId, transactionId, envelopeId, source)
    .run();
}

/** Remove a transaction's envelope mapping entirely (back to unmapped — the
 *  row resurfaces in the "needs an envelope" review queue). Returns the prior
 *  envelope id (null when there was no mapping) so the caller can reverse any
 *  auto-applied goal/debt link. Unlike a reassign, this learns nothing — any
 *  merchant/category rule the original assign created is left in place. */
export async function dbDeleteEnvelopeMapping(
  db: D1Queryable,
  userId: string,
  transactionId: string,
): Promise<{ priorEnvelopeId: string | null }> {
  const prior = await db
    .prepare(`SELECT envelope_id FROM envelope_transaction_mappings WHERE user_id = ? AND transaction_id = ?`)
    .bind(userId, transactionId)
    .first<{ envelope_id: string }>();
  if (!prior) return { priorEnvelopeId: null };
  await db
    .prepare(`DELETE FROM envelope_transaction_mappings WHERE user_id = ? AND transaction_id = ?`)
    .bind(userId, transactionId)
    .run();
  return { priorEnvelopeId: prior.envelope_id };
}

/** Insert AI/rule mappings without clobbering existing manual ones. */
export async function dbInsertAiEnvelopeMappings(
  db: D1Queryable,
  userId: string,
  mappings: Array<{ transactionId: string; envelopeId: string }>,
  source: Exclude<EnvelopeMappingSource, "manual"> = "ai",
): Promise<void> {
  if (mappings.length === 0) return;
  await db.batch(
    mappings.map((m) =>
      db
        .prepare(
          `INSERT OR IGNORE INTO envelope_transaction_mappings (id, user_id, transaction_id, envelope_id, source)
           VALUES (?, ?, ?, ?, ?)`,
        )
        .bind(crypto.randomUUID(), userId, m.transactionId, m.envelopeId, source),
    ),
  );
}

// ── The carry chain (pure — the heart of the method) ────────────────────────

export interface EnvelopeLedgerRow {
  envelopeId: string;
  month: string;
  fundedCents: number;
  carryInCents: number;
}

/**
 * Pure carry-chain math: given the materialized anchor-month rows, the active
 * envelopes, and net spend per (month, envelope) over the gap, produce the
 * ledger rows for every month AFTER the anchor up to and including
 * `targetMonth`.
 *
 *   carry_in(m+1) = funded(m) + carry_in(m) − netSpend(m)     // may be NEGATIVE
 *
 * Months between anchor and target use the envelope's CURRENT funding for
 * their snapshot (best available — the historical value wasn't materialized).
 * An envelope with no anchor row (created after the anchor) starts its chain
 * at carry_in = 0 in the first generated month.
 */
export function chainCarries(input: {
  envelopes: Array<{ id: string; monthlyFundingCents: number }>;
  anchorMonth: string | null;
  anchorRows: EnvelopeLedgerRow[];
  /** `${month}:${envelopeId}` → net spend cents (refunds netted, may be negative). */
  netByMonthEnvelope: Map<string, number>;
  targetMonth: string;
}): EnvelopeLedgerRow[] {
  const { envelopes, anchorMonth, anchorRows, netByMonthEnvelope, targetMonth } = input;
  if (envelopes.length === 0) return [];

  // No anchor → nothing to chain from; the target month seeds at carry 0.
  if (anchorMonth === null) {
    return envelopes.map((e) => ({
      envelopeId:   e.id,
      month:        targetMonth,
      fundedCents:  e.monthlyFundingCents,
      carryInCents: 0,
    }));
  }

  const anchorByEnvelope = new Map(anchorRows.map((r) => [r.envelopeId, r]));
  const out: EnvelopeLedgerRow[] = [];

  for (const e of envelopes) {
    const anchor = anchorByEnvelope.get(e.id);
    // Walk month by month from the anchor; an envelope without an anchor row
    // joins the chain at the first generated month with carry 0.
    let carry = anchor ? anchor.carryInCents : 0;
    let funded = anchor ? anchor.fundedCents : e.monthlyFundingCents;
    let month = anchorMonth;
    let materialized = !!anchor;

    while (month < targetMonth) {
      const net = netByMonthEnvelope.get(`${month}:${e.id}`) ?? 0;
      const carryOut = materialized ? funded + carry - net : 0;
      month = nextMonthStart(month);
      carry = carryOut;
      funded = e.monthlyFundingCents;
      materialized = true;
      if (month <= targetMonth) {
        out.push({ envelopeId: e.id, month, fundedCents: funded, carryInCents: carry });
      }
    }
  }
  return out;
}

// ── Lazy roll ────────────────────────────────────────────────────────────────

/** Net spend per (month, envelope) over [windowStart, windowEnd) from mapped
 *  transactions. Refunds (negative rows) net against spend. EXPLICIT MAPPING
 *  WINS: a transaction the user mapped to an envelope counts toward it
 *  regardless of category kind or the one-off flag — the manual mapping is a
 *  stronger signal than the transfer/one-off exclusion that suppresses
 *  *unmapped* rows (a saving/investing envelope is the whole point). Only
 *  mapped rows are summed here, so no exclusion clause is needed. Note the
 *  carry implication: a back-dated edit/refund landing in an already-rolled
 *  month does not ripple into materialized carry_in snapshots — same
 *  surfaced-never-auto-healed stance as elsewhere. */
async function netSpendByMonthEnvelope(
  env: CompoundEnv,
  userId: string,
  windowStart: string,
  windowEnd: string,
): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  const mappings = await env.DB_CORE
    .prepare(`SELECT transaction_id, envelope_id FROM envelope_transaction_mappings WHERE user_id = ?`)
    .bind(userId)
    .all<{ transaction_id: string; envelope_id: string }>();
  const envelopeByTxn = new Map((mappings.results ?? []).map((m) => [m.transaction_id, m.envelope_id]));
  if (envelopeByTxn.size === 0) return out;

  const { results } = await ledgerForUser(userId, env)
    .prepare(
      `SELECT id, amount_cents, date FROM transactions
       WHERE user_id = ? AND date >= ? AND date < ?`,
    )
    .bind(userId, windowStart, windowEnd)
    .all<{ id: string; amount_cents: number; date: string }>();

  for (const t of results ?? []) {
    const envelopeId = envelopeByTxn.get(t.id);
    if (!envelopeId) continue;
    const key = `${t.date.slice(0, 7)}-01:${envelopeId}`;
    out.set(key, (out.get(key) ?? 0) + t.amount_cents);
  }
  return out;
}

/** Read the already-materialized envelope_ledger rows for one (user, month). */
async function readEnvelopeMonthRows(
  db: D1Queryable,
  userId: string,
  monthStart: string,
): Promise<EnvelopeLedgerRow[]> {
  const { results } = await db
    .prepare(
      `SELECT envelope_id, month, funded_cents, carry_in_cents
       FROM envelope_ledger WHERE user_id = ? AND month = ?`,
    )
    .bind(userId, monthStart)
    .all<{ envelope_id: string; month: string; funded_cents: number; carry_in_cents: number }>();
  return (results ?? []).map((r) => ({
    envelopeId:   r.envelope_id,
    month:        r.month,
    fundedCents:  r.funded_cents,
    carryInCents: r.carry_in_cents,
  }));
}

/**
 * The pure-ish carry-chain computation shared by `ensureEnvelopeMonth`
 * (persists the result) and `projectEnvelopeMonth` (coach-view read-only
 * projection — does not persist). Reads whatever IS already materialized for
 * `monthStart`, and for any ACTIVE envelope still missing that month, walks
 * back to the nearest anchor (bounded at ROLL_WALKBACK_MONTHS) and runs
 * `chainCarries` to compute the rows that WOULD be inserted. Never writes.
 *
 * `envelopes` is the caller's already-fetched active-envelope list (both
 * callers need it anyway for their own row-building, so it's passed in
 * rather than re-queried here).
 */
async function computeEnvelopeMonthRows(
  db: D1Queryable,
  env: CompoundEnv,
  userId: string,
  monthStart: string,
  envelopes: EnvelopeBucketRow[],
): Promise<{ existing: EnvelopeLedgerRow[]; generated: EnvelopeLedgerRow[] }> {
  const existing = await readEnvelopeMonthRows(db, userId, monthStart);
  const have = new Set(existing.map((r) => r.envelopeId));
  const missing = envelopes.filter((e) => !have.has(e.id));
  if (missing.length === 0) return { existing, generated: [] };

  // Walk-back anchor: the most recent materialized month before the target,
  // within the bound. Older history reads as carry 0.
  let floor = monthStart;
  for (let i = 0; i < ROLL_WALKBACK_MONTHS; i++) floor = previousMonthStart(floor);
  const anchorRow = await db
    .prepare(
      `SELECT MAX(month) AS m FROM envelope_ledger
       WHERE user_id = ? AND month < ? AND month >= ?`,
    )
    .bind(userId, monthStart, floor)
    .first<{ m: string | null }>();
  const anchorMonth = anchorRow?.m ?? null;

  let anchorRows: EnvelopeLedgerRow[] = [];
  let netByMonthEnvelope = new Map<string, number>();
  if (anchorMonth) {
    anchorRows = await readEnvelopeMonthRows(db, userId, anchorMonth);
    netByMonthEnvelope = await netSpendByMonthEnvelope(env, userId, anchorMonth, monthStart);
  }

  const generated = chainCarries({
    envelopes:   missing.map((e) => ({ id: e.id, monthlyFundingCents: e.monthlyFundingCents })),
    anchorMonth, anchorRows, netByMonthEnvelope,
    targetMonth: monthStart,
  });
  return { existing, generated };
}

/**
 * Materialize the envelope_ledger rows for `monthStart`, lazily rolling
 * forward from the most recent materialized month (bounded at
 * ROLL_WALKBACK_MONTHS — older gaps read as carry_in = 0). Idempotent and
 * race-safe: inserts are INSERT OR IGNORE on (user_id, envelope_id, month),
 * so concurrent first-reads (web + mobile racing on the 1st) settle on one
 * row. Returns the month's rows for the ACTIVE envelopes plus whether this
 * call actually materialized new rows (`rolled` — the telemetry signal; a
 * re-read of an already-rolled month returns rolled: false).
 *
 * Partner view (Gap 2): callers pass the budget OWNER's userId — the roll is
 * a state-advancing read and persists under the owner like mapping writes.
 *
 * CLIENT-facing paths only (`/api/envelope/summary` and the AI summary
 * generators) — this is the spec's "lazy, page-first" write. COACH-view
 * surfaces (the roster, the coach client-detail route) must never trigger
 * this write from a coach's own GET; they call `projectEnvelopeMonth`
 * instead, which shares this function's carry math but never persists.
 */
export async function ensureEnvelopeMonth(
  db: D1Queryable,
  env: CompoundEnv,
  userId: string,
  monthStart: string,
): Promise<{ rows: EnvelopeLedgerRow[]; rolled: boolean }> {
  const envelopes = await dbListEnvelopes(db, userId);
  if (envelopes.length === 0) return { rows: [], rolled: false };

  const { existing, generated } = await computeEnvelopeMonthRows(db, env, userId, monthStart, envelopes);
  if (generated.length === 0) return { rows: existing, rolled: false };

  await db.batch(
    generated.map((r) =>
      db
        .prepare(
          `INSERT OR IGNORE INTO envelope_ledger (id, user_id, envelope_id, month, funded_cents, carry_in_cents)
           VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .bind(crypto.randomUUID(), userId, r.envelopeId, r.month, r.fundedCents, r.carryInCents),
    ),
  );
  // Re-read rather than trusting the in-memory `generated` values: concurrent
  // first-reads race on INSERT OR IGNORE, and the canonical row is whatever
  // actually landed, not necessarily what THIS call computed.
  return { rows: await readEnvelopeMonthRows(db, userId, monthStart), rolled: generated.length > 0 };
}

/**
 * Read-only twin of `ensureEnvelopeMonth` for COACH-view surfaces
 * (`buildEnvelopeMonthOverview` — the roster + coach client-detail route):
 * computes the exact rows `ensureEnvelopeMonth` would insert for `monthStart`
 * (same carry math, same anchor walk-back), but never writes to
 * `envelope_ledger`. A coach's GET must not have a side effect on the
 * client's data — this is what keeps a 100-envelope-client roster load from
 * issuing one INSERT batch per client on the first render after a month
 * rollover.
 *
 * Because nothing is persisted, a coach viewing a client who hasn't opened
 * their OWN dashboard yet this month recomputes the projection on every
 * read (no materialized row to short-circuit against) — more D1 reads than
 * the persisted path in that specific window, but zero writes, which is the
 * point. The values are identical either way: the write path and this
 * projection share `computeEnvelopeMonthRows`.
 *
 * `envelopes` is optional — pass the caller's already-fetched active-envelope
 * list to skip a redundant `dbListEnvelopes` call (both `ensureEnvelopeMonth`
 * and this function otherwise each fetch it independently).
 */
export async function projectEnvelopeMonth(
  db: D1Queryable,
  env: CompoundEnv,
  userId: string,
  monthStart: string,
  envelopes?: EnvelopeBucketRow[],
): Promise<{ rows: EnvelopeLedgerRow[] }> {
  const list = envelopes ?? (await dbListEnvelopes(db, userId));
  if (list.length === 0) return { rows: [] };

  const { existing, generated } = await computeEnvelopeMonthRows(db, env, userId, monthStart, list);
  return { rows: [...existing, ...generated] };
}

// ── Current-month spend aggregation ──────────────────────────────────────────

export interface EnvelopeTxnLite {
  id: string;
  merchant: string;
  amountCents: number;
  date: string;
}

export interface EnvelopeMonthSpend {
  /** envelope_id → NET cents spent this month (mapped txns, refunds netted). */
  spentByEnvelope: Map<string, number>;
  /** Current-month spend transactions with no mapping yet. */
  unmapped: EnvelopeTxnLite[];
  /** transaction_id → mapping source, for "AI-categorized" flags. */
  sourceByTxn: Map<string, EnvelopeMappingSource>;
}

/**
 * Merge per-user EnvelopeMonthSpend results (over a household's userIds) into
 * one household total: net spend summed per envelope_id, unmapped concatenated
 * (newest first), sources unioned. Envelopes are owner-owned, so partner
 * mappings reference the owner's envelope ids and sum into the same envelope.
 */
export function mergeEnvelopeSpend(spends: EnvelopeMonthSpend[]): EnvelopeMonthSpend {
  const spentByEnvelope = new Map<string, number>();
  const unmapped: EnvelopeTxnLite[] = [];
  const sourceByTxn = new Map<string, EnvelopeMappingSource>();
  for (const s of spends) {
    for (const [id, cents] of s.spentByEnvelope) spentByEnvelope.set(id, (spentByEnvelope.get(id) ?? 0) + cents);
    unmapped.push(...s.unmapped);
    for (const [txnId, src] of s.sourceByTxn) sourceByTxn.set(txnId, src);
  }
  unmapped.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
  return { spentByEnvelope, unmapped, sourceByTxn };
}

/**
 * Household-merged envelope spend for one budget OWNER — both spouses' spend
 * summed per envelope. Convenience for single-subject callers (AI summaries)
 * that need the raw spend map alongside their own ledger reads.
 */
export async function householdEnvelopeSpend(
  env: CompoundEnv,
  ownerId: string,
  monthStart: string,
): Promise<EnvelopeMonthSpend> {
  const scope = await getHouseholdReadScope(ownerId, env);
  return mergeEnvelopeSpend([
    ...(await computeEnvelopeSpendForUsers(scope.userIds, env, monthStart)).values(),
  ]);
}

/**
 * Current-month per-envelope net spend for a set of envelope users. Mapped
 * rows of ANY sign net together (a mapped refund reduces the envelope's
 * spend); the unmapped review list carries charges only (amount > 0),
 * matching the zero-based dashboard. Roster reads are cross-tenant: routed
 * via the first user's ledger store. Keep ids per call ≤ 10.
 *
 * EXPLICIT MAPPING WINS: the transfer/one-off exclusion is applied ONLY to
 * decide whether an UNmapped transaction surfaces in the review queue (we
 * never auto-surface transfers or one-offs for envelope assignment — that
 * caused the 2026-06-12 AI mis-mapping incident). A transaction the user
 * explicitly mapped to an envelope counts toward it regardless of category
 * kind or the one-off flag, so saving/investing envelopes work as intended.
 */
export async function computeEnvelopeSpendForUsers(
  userIds: string[],
  env: CompoundEnv,
  monthStart: string,
): Promise<Map<string, EnvelopeMonthSpend>> {
  const out = new Map<string, EnvelopeMonthSpend>();
  if (userIds.length === 0) return out;
  for (const uid of userIds) {
    out.set(uid, { spentByEnvelope: new Map(), unmapped: [], sourceByTxn: new Map() });
  }

  const ph = userIds.map(() => "?").join(",");
  // No SQL exclusion: a mapped transfer/one-off must still count toward its
  // envelope. The exclusion is applied in JS to the unmapped branch only.
  const excludedCatIds = new Set(await getCashflowExcludedCategoryIdsForUsers(userIds, env));

  // Fetch the month's transactions FIRST (sequenced, not Promise.all'd with
  // the mapping read below): envelope_transaction_mappings has no date column,
  // so a mapping read unbounded by the month reads the users' ENTIRE lifetime
  // mapping history on every dashboard/roster view even though only ids
  // present in this month's transactions are ever consumed below. Trade: this
  // loses the read/read overlap the old Promise.all got for free, in exchange
  // for a bounded mapping read — mirrors the chunk pattern in
  // lib/budget-methods/mapping.ts:151-169 (resolveTransactionMappings).
  const { results: txnResults } = await ledgerForUser(userIds[0]!, env)
    .prepare(
      `SELECT id, user_id, COALESCE(merchant_name, name) AS merchant, amount_cents, date,
              category_id, excluded_from_rate
       FROM transactions
       WHERE user_id IN (${ph}) AND date >= ?
       ORDER BY date DESC`,
    )
    .bind(...userIds, monthStart)
    .all<{ id: string; user_id: string; merchant: string | null; amount_cents: number; date: string; category_id: string | null; excluded_from_rate: number }>();
  const txns = txnResults ?? [];

  const mappingByUserTxn = new Map<string, { envelopeId: string; source: EnvelopeMappingSource }>();
  if (txns.length > 0) {
    const txnIds = txns.map((t) => t.id);
    // D1 binds ≤100 params — chunk with headroom for the leading user_id list.
    const idChunk = Math.max(1, MAPPING_ID_CHUNK - userIds.length);
    for (let i = 0; i < txnIds.length; i += idChunk) {
      const idsSlice = txnIds.slice(i, i + idChunk);
      const idPh = idsSlice.map(() => "?").join(",");
      const { results } = await env.DB_CORE
        .prepare(
          // JOIN against ACTIVE envelopes only — a transaction mapped to a
          // soft-deleted envelope reads as unmapped so it resurfaces for review
          // instead of silently vanishing (same stance as zero-based Gap 13).
          `SELECT m.user_id, m.transaction_id, m.envelope_id, m.source
           FROM envelope_transaction_mappings m
           JOIN envelope_buckets b ON b.id = m.envelope_id AND b.deleted_at IS NULL
           WHERE m.user_id IN (${ph}) AND m.transaction_id IN (${idPh})`,
        )
        .bind(...userIds, ...idsSlice)
        .all<{ user_id: string; transaction_id: string; envelope_id: string; source: EnvelopeMappingSource }>();
      for (const m of results ?? []) {
        mappingByUserTxn.set(`${m.user_id}:${m.transaction_id}`, { envelopeId: m.envelope_id, source: m.source });
      }
    }
  }

  for (const t of txns) {
    const entry = out.get(t.user_id);
    if (!entry) continue;
    const mapping = mappingByUserTxn.get(`${t.user_id}:${t.id}`);
    if (mapping) {
      // Explicit mapping wins — counts regardless of kind / one-off flag.
      entry.spentByEnvelope.set(
        mapping.envelopeId,
        (entry.spentByEnvelope.get(mapping.envelopeId) ?? 0) + t.amount_cents,
      );
      entry.sourceByTxn.set(t.id, mapping.source);
    } else if (
      t.amount_cents > 0 &&
      t.excluded_from_rate === 0 &&
      !(t.category_id !== null && excludedCatIds.has(t.category_id))
    ) {
      // Unmapped: only surface for review if it's real spend (not a transfer,
      // not a user-flagged one-off) — never auto-offer transfers/one-offs.
      entry.unmapped.push({
        id:          t.id,
        merchant:    t.merchant ?? "Unknown",
        amountCents: t.amount_cents,
        date:        t.date,
      });
    }
  }
  return out;
}

// ── Bucket drill-down (one envelope, one month) ──────────────────────────────

export interface EnvelopeBucketTxnRow {
  id: string;
  date: string;
  merchantName: string | null;
  name: string;
  amountCents: number;
  categoryId: string | null;
  accountId: string;
  notes: string | null;
  pending: boolean;
  logoUrl: string | null;
  createdAt: string;
  excludedFromRate: boolean;
  isManual: boolean;
  source: EnvelopeMappingSource;
  /** The household member who owns this transaction — "you vs partner"
   *  attribution. Equals the budget owner for solo users. */
  ownerId: string;
}

export interface EnvelopeMonthTransactions {
  /** null when the envelope id doesn't belong to the owner. */
  envelopeName: string | null;
  /** Sum of `transactions[].amountCents` — equals the dashboard's
   *  spentByEnvelope for this envelope (reconciliation contract). */
  spentCents: number;
  transactions: EnvelopeBucketTxnRow[];
}

/**
 * The transactions mapped to ONE envelope this month — the drill-down behind
 * "tap an envelope to see what's inside it". HOUSEHOLD-scoped (Gap 2): the
 * caller passes the budget OWNER's id and this expands to the owner's household
 * so both spouses' transactions mapped into the shared envelope appear. Reads
 * with the SAME filter as computeEnvelopeSpendForUsers (`date >= monthStart`,
 * mappings JOIN-ed to ACTIVE envelopes, explicit mapping wins → no exclusion
 * clause, all signs summed) so `spentCents` reconciles EXACTLY to the
 * envelope's spend bar. Includes refunds (negative rows) so the list sums to
 * spentCents. Each row carries its `ownerId` for per-member attribution.
 */
export async function listEnvelopeMonthTransactions(
  env: CompoundEnv,
  ownerId: string,
  monthStart: string,
  envelopeId: string,
): Promise<EnvelopeMonthTransactions> {
  const scope = await getHouseholdReadScope(ownerId, env);
  const ph = scope.userIds.map(() => "?").join(",");
  const [nameRow, mappingRes] = await Promise.all([
    env.DB_CORE
      .prepare(`SELECT name FROM envelope_buckets WHERE user_id = ? AND id = ? AND deleted_at IS NULL`)
      .bind(ownerId, envelopeId)
      .first<{ name: string }>(),
    env.DB_CORE
      .prepare(
        // ACTIVE envelope only — matches the summary aggregation; a mapping to
        // a soft-deleted envelope reads as unmapped there, so it must not
        // appear here either. Household-wide: a partner's mapping references the
        // owner's envelope id, stamped under the partner's user_id.
        `SELECT m.transaction_id, m.source
         FROM envelope_transaction_mappings m
         JOIN envelope_buckets b ON b.id = m.envelope_id AND b.deleted_at IS NULL
         WHERE m.user_id IN (${ph}) AND m.envelope_id = ?`,
      )
      .bind(...scope.userIds, envelopeId)
      .all<{ transaction_id: string; source: EnvelopeMappingSource }>(),
  ]);

  const sourceByTxn = new Map((mappingRes.results ?? []).map((m) => [m.transaction_id, m.source]));
  if (sourceByTxn.size === 0) {
    return { envelopeName: nameRow?.name ?? null, spentCents: 0, transactions: [] };
  }

  const { results } = await ledgerForUser(scope.userIds[0]!, env)
    .prepare(
      `SELECT id, user_id, date, merchant_name, name, amount_cents, category_id,
              account_id, notes, pending, merchant_logo_url, created_at,
              excluded_from_rate, is_manual
       FROM transactions
       WHERE user_id IN (${ph}) AND date >= ?
       ORDER BY date DESC, id DESC`,
    )
    .bind(...scope.userIds, monthStart)
    .all<{
      id: string; user_id: string; date: string; merchant_name: string | null; name: string;
      amount_cents: number; category_id: string | null; account_id: string;
      notes: string | null; pending: number; merchant_logo_url: string | null;
      created_at: string; excluded_from_rate: number; is_manual: number;
    }>();

  const transactions: EnvelopeBucketTxnRow[] = [];
  let spentCents = 0;
  for (const t of results ?? []) {
    const source = sourceByTxn.get(t.id);
    if (!source) continue;
    spentCents += t.amount_cents;
    transactions.push({
      id:               t.id,
      date:             t.date,
      merchantName:     t.merchant_name,
      name:             t.name,
      amountCents:      t.amount_cents,
      categoryId:       t.category_id,
      accountId:        t.account_id,
      notes:            t.notes,
      pending:          t.pending === 1,
      logoUrl:          t.merchant_logo_url,
      createdAt:        t.created_at,
      excludedFromRate: t.excluded_from_rate === 1,
      isManual:         t.is_manual === 1,
      source,
      ownerId:          t.user_id,
    });
  }
  return { envelopeName: nameRow?.name ?? null, spentCents, transactions };
}

// ── Month overview (coach surfaces) ──────────────────────────────────────────

export interface EnvelopeMonthOverviewRow {
  id: string;
  name: string;
  fundedCents: number;
  /** May be NEGATIVE — strict carry semantics. */
  carryInCents: number;
  availableCents: number;
  spentCents: number;
  remainingCents: number;
}

export interface EnvelopeMonthOverview {
  envelopes: EnvelopeMonthOverviewRow[];
  fundedTotalCents: number;
  carryInTotalCents: number;
  spentThisMonthCents: number;
  remainingTotalCents: number;
  /** netSpend > (funded + carry_in) × 1.05 — the status ladder's over rule. */
  envelopesOverBudget: number;
  unmappedCount: number;
}

const OVER_BUDGET_TOLERANCE = 1.05;

/**
 * The coach roster/detail view of one envelope user's current month — the
 * SAME derivation as GET /api/envelope/summary (ledger snapshot governs
 * funded; balances derived live from mapped spend, never persisted) so the
 * coach can't see a different number than the client's dashboard. No AI
 * mapping pass (coach reads are passive).
 *
 * READ-ONLY (2026-07-10 perf fix): uses `projectEnvelopeMonth`, NOT
 * `ensureEnvelopeMonth` — a coach's GET must never write `envelope_ledger`
 * rows (that write belongs to the client-facing lazy roll only). The
 * projection computes the exact would-be-rolled values via the same carry
 * math, so the coach and the client always see identical numbers; the only
 * difference is this path never persists them.
 *
 * Household-aware (Gap 2): `userId` is the budget OWNER; envelopes + the ledger
 * roll are theirs, but SPEND sums the whole household (both spouses' own-account
 * transactions mapped into the shared envelopes). Solo users/owners resolve to
 * a single-member scope (unchanged).
 */
export async function buildEnvelopeMonthOverview(
  env: CompoundEnv,
  userId: string,
  monthStart: string,
): Promise<EnvelopeMonthOverview> {
  const scope = await getHouseholdReadScope(userId, env);
  const envelopes = await dbListEnvelopes(env.DB_CORE, userId);
  const { rows: ledgerRows } = await projectEnvelopeMonth(env.DB_CORE, env, userId, monthStart, envelopes);
  const spend = mergeEnvelopeSpend([
    ...(await computeEnvelopeSpendForUsers(scope.userIds, env, monthStart)).values(),
  ]);

  const carryByEnvelope = new Map(ledgerRows.map((r) => [r.envelopeId, r]));
  const rows: EnvelopeMonthOverviewRow[] = envelopes.map((e) => {
    const ledger = carryByEnvelope.get(e.id);
    const funded  = ledger?.fundedCents ?? e.monthlyFundingCents;
    const carryIn = ledger?.carryInCents ?? 0;
    const spent   = spend.spentByEnvelope.get(e.id) ?? 0;
    return {
      id:             e.id,
      name:           e.name,
      fundedCents:    funded,
      carryInCents:   carryIn,
      availableCents: funded + carryIn,
      spentCents:     spent,
      remainingCents: funded + carryIn - spent,
    };
  });
  return {
    envelopes:           rows,
    fundedTotalCents:    rows.reduce((s, r) => s + r.fundedCents, 0),
    carryInTotalCents:   rows.reduce((s, r) => s + r.carryInCents, 0),
    spentThisMonthCents: rows.reduce((s, r) => s + r.spentCents, 0),
    remainingTotalCents: rows.reduce((s, r) => s + r.remainingCents, 0),
    envelopesOverBudget: rows.filter((r) => r.spentCents > r.availableCents * OVER_BUDGET_TOLERANCE).length,
    unmappedCount:       spend.unmapped.length,
  };
}

// ── Batched coach-roster overview (many clients per call, 2026-07-10) ──────

function chunkIds<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/**
 * Batched multi-user form of `netSpendByMonthEnvelope` — same carry-chain
 * semantics (explicit mapping wins; refunds net; OWNER-scoped exactly like
 * the single-user function — a mapping stamped under a household partner is
 * not found here, mirroring `ensureEnvelopeMonth`'s existing scope, which has
 * never been household-expanded), but resolves net spend for MANY owners'
 * anchor walk-backs in one pass instead of one D1 round-trip pair per owner.
 * Used only by `buildEnvelopeMonthOverviewsForClients`.
 *
 * Mirrors the Fix-1 month-bounded mapping pattern: fetch the window's
 * transactions FIRST (one bounded IN-query), then bound the mapping read to
 * just those transaction ids — a per-owner unbounded mapping fetch (× however
 * many owners are walking back an anchor in the same roster read) would be
 * the same lifetime-history problem Fix 1 solved for the dashboard spend
 * reads, just multiplied by owner count.
 */
async function netSpendByMonthEnvelopeForUsers(
  env: CompoundEnv,
  ownerIds: string[],
  windowStart: string,
  windowEnd: string,
): Promise<Map<string, Map<string, number>>> {
  const out = new Map<string, Map<string, number>>();
  for (const uid of ownerIds) out.set(uid, new Map());
  if (ownerIds.length === 0) return out;

  const ph = ownerIds.map(() => "?").join(",");
  const { results: txnResults } = await ledgerForUser(ownerIds[0]!, env)
    .prepare(
      `SELECT id, user_id, amount_cents, date FROM transactions
       WHERE user_id IN (${ph}) AND date >= ? AND date < ?`,
    )
    .bind(...ownerIds, windowStart, windowEnd)
    .all<{ id: string; user_id: string; amount_cents: number; date: string }>();
  const txns = txnResults ?? [];
  if (txns.length === 0) return out;

  const txnById = new Map(txns.map((t) => [t.id, t]));
  const txnIds = txns.map((t) => t.id);
  const idChunk = Math.max(1, MAPPING_ID_CHUNK - ownerIds.length);
  for (let i = 0; i < txnIds.length; i += idChunk) {
    const idsSlice = txnIds.slice(i, i + idChunk);
    const idPh = idsSlice.map(() => "?").join(",");
    const { results } = await env.DB_CORE
      .prepare(
        `SELECT user_id, transaction_id, envelope_id FROM envelope_transaction_mappings
         WHERE user_id IN (${ph}) AND transaction_id IN (${idPh})`,
      )
      .bind(...ownerIds, ...idsSlice)
      .all<{ user_id: string; transaction_id: string; envelope_id: string }>();
    for (const m of results ?? []) {
      const t = txnById.get(m.transaction_id);
      // Only count a mapping stamped under the SAME user_id as the
      // transaction it references — mirrors the single-user function's bare
      // `WHERE user_id = ?` on both the mapping and the ledger sides; this
      // batched form just widens each side's equality to an IN-list.
      if (!t || t.user_id !== m.user_id) continue;
      const perOwner = out.get(m.user_id)!;
      const key = `${t.date.slice(0, 7)}-01:${m.envelope_id}`;
      perOwner.set(key, (perOwner.get(key) ?? 0) + t.amount_cents);
    }
  }
  return out;
}

function emptyEnvelopeOverview(): EnvelopeMonthOverview {
  return {
    envelopes: [], fundedTotalCents: 0, carryInTotalCents: 0,
    spentThisMonthCents: 0, remainingTotalCents: 0, envelopesOverBudget: 0, unmappedCount: 0,
  };
}

/**
 * Batched coach-roster form of `buildEnvelopeMonthOverview` — computes the
 * month overview for a CHUNK of envelope clients via IN-queries instead of
 * one `buildEnvelopeMonthOverview()` call per client (each of which issues
 * ~7-9 sequential D1 round trips: household scope, envelope list, the lazy
 * roll's own envelope-list + ledger + anchor + net-spend reads, and the
 * per-client spend aggregation). A 100-client all-envelope roster made of
 * per-client calls can approach the ~1,000-subrequest/invocation ceiling;
 * this batches every step across the whole chunk instead.
 *
 * READ-ONLY like `buildEnvelopeMonthOverview` (never writes
 * `envelope_ledger` — see `projectEnvelopeMonth`), and shares the exact same
 * carry math (`chainCarries`) so a coach viewing many clients at once sees
 * identical numbers to viewing them one at a time.
 *
 * `householdOf` is the caller's ALREADY-RESOLVED household expansion (built
 * via `getHouseholdMembersForUsers`, the same helper the zero-based/50-30-20/
 * PYF batched sections in lib/budget-methods/coach-summary.ts already use) —
 * avoids one `getHouseholdReadScope` call per owner for the same membership
 * data. The bucket→goal/debt auto-apply and the carry chain itself stay
 * owner-scoped (unaffected by household expansion, matching Gap 2's stated
 * v1 limitation); only the SPEND figures are household-summed.
 */
export async function buildEnvelopeMonthOverviewsForClients(
  env: CompoundEnv,
  ownerIds: string[],
  monthStart: string,
  householdOf: (ownerId: string) => string[],
): Promise<Map<string, EnvelopeMonthOverview>> {
  const out = new Map<string, EnvelopeMonthOverview>();
  if (ownerIds.length === 0) return out;

  const db = env.DB_CORE;
  const ph = ownerIds.map(() => "?").join(",");

  // 1) Active envelopes for every owner, one IN-query.
  const { results: envRows } = await db
    .prepare(
      `SELECT id, user_id, name, color, monthly_funding_cents, sort_order
       FROM envelope_buckets WHERE user_id IN (${ph}) AND deleted_at IS NULL
       ORDER BY user_id, name COLLATE NOCASE ASC`,
    )
    .bind(...ownerIds)
    .all<{ id: string; user_id: string; name: string; color: string | null; monthly_funding_cents: number; sort_order: number }>();
  const envelopesByOwner = new Map<string, EnvelopeBucketRow[]>();
  for (const uid of ownerIds) envelopesByOwner.set(uid, []);
  for (const r of envRows ?? []) {
    const list = envelopesByOwner.get(r.user_id) ?? [];
    list.push({ id: r.id, name: r.name, color: r.color, monthlyFundingCents: r.monthly_funding_cents, sortOrder: r.sort_order });
    envelopesByOwner.set(r.user_id, list);
  }
  const activeOwnerIds = ownerIds.filter((uid) => (envelopesByOwner.get(uid) ?? []).length > 0);
  if (activeOwnerIds.length === 0) {
    for (const uid of ownerIds) out.set(uid, emptyEnvelopeOverview());
    return out;
  }

  // 2) This month's already-materialized ledger rows, one IN-query.
  const activePh = activeOwnerIds.map(() => "?").join(",");
  const { results: monthRows } = await db
    .prepare(
      `SELECT user_id, envelope_id, month, funded_cents, carry_in_cents
       FROM envelope_ledger WHERE user_id IN (${activePh}) AND month = ?`,
    )
    .bind(...activeOwnerIds, monthStart)
    .all<{ user_id: string; envelope_id: string; month: string; funded_cents: number; carry_in_cents: number }>();
  const existingByOwner = new Map<string, EnvelopeLedgerRow[]>();
  for (const uid of activeOwnerIds) existingByOwner.set(uid, []);
  for (const r of monthRows ?? []) {
    const list = existingByOwner.get(r.user_id) ?? [];
    list.push({ envelopeId: r.envelope_id, month: r.month, fundedCents: r.funded_cents, carryInCents: r.carry_in_cents });
    existingByOwner.set(r.user_id, list);
  }

  // 3) Owners whose current month isn't fully materialized yet need the
  //    walk-back projection — same ROLL_WALKBACK_MONTHS bound for every
  //    owner since monthStart is shared across the whole roster read.
  let floor = monthStart;
  for (let i = 0; i < ROLL_WALKBACK_MONTHS; i++) floor = previousMonthStart(floor);

  const missingOwnerIds = activeOwnerIds.filter((uid) => {
    const envelopes = envelopesByOwner.get(uid) ?? [];
    const have = new Set((existingByOwner.get(uid) ?? []).map((r) => r.envelopeId));
    return envelopes.some((e) => !have.has(e.id));
  });

  const projectedByOwner = new Map<string, EnvelopeLedgerRow[]>();
  if (missingOwnerIds.length > 0) {
    // Per-owner anchor month: the most recent materialized month before
    // monthStart, within the walk-back bound. GROUP BY batches every owner's
    // MAX(month) in one query (monthStart/floor are shared across the chunk).
    const missPh = missingOwnerIds.map(() => "?").join(",");
    const { results: anchorRows } = await db
      .prepare(
        `SELECT user_id, MAX(month) AS m FROM envelope_ledger
         WHERE user_id IN (${missPh}) AND month < ? AND month >= ?
         GROUP BY user_id`,
      )
      .bind(...missingOwnerIds, monthStart, floor)
      .all<{ user_id: string; m: string | null }>();
    const anchorMonthByOwner = new Map<string, string | null>();
    for (const uid of missingOwnerIds) anchorMonthByOwner.set(uid, null);
    for (const r of anchorRows ?? []) anchorMonthByOwner.set(r.user_id, r.m);

    const ownersWithAnchor = missingOwnerIds.filter((uid) => anchorMonthByOwner.get(uid) !== null);
    const anchorLedgerByOwner = new Map<string, EnvelopeLedgerRow[]>();
    let netByOwnerMonthEnvelope = new Map<string, Map<string, number>>();
    if (ownersWithAnchor.length > 0) {
      // Chunk defensively — worst case every owner has a DISTINCT anchor
      // month, so one batch's binds = ownersInBatch + monthsInBatch ≤ 2×
      // ANCHOR_CHUNK; 40 keeps that ≤80.
      const ANCHOR_CHUNK = 40;
      for (const ownersChunk of chunkIds(ownersWithAnchor, ANCHOR_CHUNK)) {
        const monthsInChunk = [...new Set(ownersChunk.map((uid) => anchorMonthByOwner.get(uid)!))];
        const awPh = ownersChunk.map(() => "?").join(",");
        const amPh = monthsInChunk.map(() => "?").join(",");
        const { results: anchorLedgerRows } = await db
          .prepare(
            `SELECT user_id, envelope_id, month, funded_cents, carry_in_cents
             FROM envelope_ledger WHERE user_id IN (${awPh}) AND month IN (${amPh})`,
          )
          .bind(...ownersChunk, ...monthsInChunk)
          .all<{ user_id: string; envelope_id: string; month: string; funded_cents: number; carry_in_cents: number }>();
        for (const r of anchorLedgerRows ?? []) {
          // Keep only the row matching THIS owner's own anchor month — the
          // IN-list can also return a different owner's row from a month
          // that happens to coincide with another owner's anchor.
          if (r.month !== anchorMonthByOwner.get(r.user_id)) continue;
          const list = anchorLedgerByOwner.get(r.user_id) ?? [];
          list.push({ envelopeId: r.envelope_id, month: r.month, fundedCents: r.funded_cents, carryInCents: r.carry_in_cents });
          anchorLedgerByOwner.set(r.user_id, list);
        }
      }

      // Net spend per (owner, month, envelope) across [floor, monthStart) —
      // a superset of each owner's real [anchorMonth, monthStart) window;
      // chainCarries only reads the months it actually walks for that owner,
      // so the extra months fetched here are harmless.
      netByOwnerMonthEnvelope = await netSpendByMonthEnvelopeForUsers(env, ownersWithAnchor, floor, monthStart);
    }

    for (const uid of missingOwnerIds) {
      const envelopes = envelopesByOwner.get(uid) ?? [];
      const have = new Set((existingByOwner.get(uid) ?? []).map((r) => r.envelopeId));
      const missing = envelopes.filter((e) => !have.has(e.id));
      const generated = chainCarries({
        envelopes: missing.map((e) => ({ id: e.id, monthlyFundingCents: e.monthlyFundingCents })),
        anchorMonth: anchorMonthByOwner.get(uid) ?? null,
        anchorRows: anchorLedgerByOwner.get(uid) ?? [],
        netByMonthEnvelope: netByOwnerMonthEnvelope.get(uid) ?? new Map(),
        targetMonth: monthStart,
      });
      projectedByOwner.set(uid, generated);
    }
  }

  // 4) Household-scoped spend for every owner, chunked (mirrors coach-
  //    summary's computeSpendChunked helper; envelope's own transaction
  //    query carries no exclusion-clause bind cost — see
  //    computeEnvelopeSpendForUsers — so this chunk can be generous).
  const allExpanded = [...new Set(activeOwnerIds.flatMap(householdOf))];
  const spendByMember = new Map<string, EnvelopeMonthSpend>();
  for (const c of chunkIds(allExpanded, 80)) {
    for (const [k, v] of await computeEnvelopeSpendForUsers(c, env, monthStart)) spendByMember.set(k, v);
  }

  for (const uid of ownerIds) {
    const envelopes = envelopesByOwner.get(uid) ?? [];
    if (envelopes.length === 0) { out.set(uid, emptyEnvelopeOverview()); continue; }
    const ledgerRows = [...(existingByOwner.get(uid) ?? []), ...(projectedByOwner.get(uid) ?? [])];
    const carryByEnvelope = new Map(ledgerRows.map((r) => [r.envelopeId, r]));
    const spend = mergeEnvelopeSpend(
      householdOf(uid).map((m) => spendByMember.get(m)).filter((s): s is EnvelopeMonthSpend => !!s),
    );
    const rows: EnvelopeMonthOverviewRow[] = envelopes.map((e) => {
      const ledger = carryByEnvelope.get(e.id);
      const funded  = ledger?.fundedCents ?? e.monthlyFundingCents;
      const carryIn = ledger?.carryInCents ?? 0;
      const spent   = spend.spentByEnvelope.get(e.id) ?? 0;
      return {
        id:             e.id,
        name:           e.name,
        fundedCents:    funded,
        carryInCents:   carryIn,
        availableCents: funded + carryIn,
        spentCents:     spent,
        remainingCents: funded + carryIn - spent,
      };
    });
    out.set(uid, {
      envelopes:           rows,
      fundedTotalCents:    rows.reduce((s, r) => s + r.fundedCents, 0),
      carryInTotalCents:   rows.reduce((s, r) => s + r.carryInCents, 0),
      spentThisMonthCents: rows.reduce((s, r) => s + r.spentCents, 0),
      remainingTotalCents: rows.reduce((s, r) => s + r.remainingCents, 0),
      envelopesOverBudget: rows.filter((r) => r.spentCents > r.availableCents * OVER_BUDGET_TOLERANCE).length,
      unmappedCount:       spend.unmapped.length,
    });
  }
  return out;
}
