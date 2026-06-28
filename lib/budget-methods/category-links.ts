/**
 * Ledger-category→bucket links for the four mapping-based budget methods
 * (envelope, zero_based, fifty_thirty_twenty, custom) — migration 0098.
 *
 * The single-dropdown unification: the user links a LEDGER category to a
 * method bucket once ("Always put Dining in Eating out"), and from then on
 * picking that category on a transaction also assigns the bucket — the
 * method chip becomes display + override instead of a second mandatory
 * dropdown.
 *
 * Links are EXPLICIT, unlike migration 0097's merchant rules which learn
 * implicitly on every manual assign: a category is much broader than a
 * merchant, so relinking it silently on a one-off correction would be too
 * aggressive. Creation happens from the chip's post-assign toast (web) /
 * prompt (mobile) via POST /api/method-links; re-linking overwrites
 * (last-write-wins per category).
 *
 * Three apply points:
 *
 *   • applyCategoryLinkForTransaction — a category change on one transaction
 *     (web Server Action + REST PATCH mirror). The link result REPLACES the
 *     row's existing mapping (the category pick is fresh explicit intent —
 *     a later per-row chip override still wins because it's later).
 *
 *   • applyCategoryLinks — the lazy mapUnmapped* pass, AFTER merchant rules
 *     (specific beats general), BEFORE the Workers-AI batch. Unmapped rows
 *     only; hits are written by the caller as source='rule'.
 *
 *   • dbBackApplyCategoryLink — on link creation, fill the owner's other
 *     CURRENT-MONTH unmapped transactions of that category (INSERT OR
 *     IGNORE — existing manual/AI rows never clobbered; historical months
 *     never touched, same stance as merchant-rule back-apply).
 *
 * Scope is the BUDGET OWNER's user_id (Gap 2) for links and mapping writes.
 * Back-apply reads the OWNER's ledger only — a household partner's own
 * transactions are picked up by the lazy pass instead.
 *
 * Dead targets (soft-deleted envelope/zero-based category, archived custom
 * bucket) and archived ledger categories are NON-matches at apply time —
 * the link row is never auto-deleted.
 */

import type { CompoundEnv } from "@/lib/db/env";
import type { D1Queryable } from "@/lib/db/server-session";
import { ledgerForUser } from "@/lib/db/ledger";
import { listAssignableBuckets } from "@/lib/budget-methods/mapping";
import { getMethodPageContext, framedMethod } from "@/lib/budget-methods/page-context";
import { dbUpsertMapping, dbInsertAiMappings } from "@/lib/budget-methods/zero-based/setup";
import { dbUpsertBucketMapping, dbInsertAiBucketMappings } from "@/lib/budget-methods/fifty-thirty-twenty/setup";
import { dbUpsertCustomMapping, dbInsertAiCustomMappings } from "@/lib/budget-methods/custom/setup";
import { dbUpsertEnvelopeMapping, dbInsertAiEnvelopeMappings } from "@/lib/budget-methods/envelope/setup";
import type { FiftyThirtyTwentyBucket } from "@/lib/budget-methods/types";
import type { MappingRuleMethod, MappingRuleMatch } from "@/lib/budget-methods/mapping-rules";
import { handleBucketMappingChange, applyBucketLinksForNewMappings } from "@/lib/budget-methods/target-links";
import { resolveHouseholdTxnOwner } from "@/lib/budget-methods/txn-owner";
import { trackEvent } from "@/lib/analytics/events";
import { logger } from "@/lib/log";

const log = logger.child({ module: "budget-methods.category-links" });

/** Same four methods as merchant rules — the ones with mapping tables. */
export type CategoryLinkMethod = MappingRuleMethod;

export interface CategoryLink {
  categoryId: string;
  targetId:   string;
}

// D1 binds at most 100 parameters per statement — chunk IN(...) lists with
// headroom for leading binds (see d1-bound-param memory).
const IN_CHUNK = 90;

function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

export async function dbListCategoryLinks(
  core: D1Queryable,
  ownerId: string,
  method: CategoryLinkMethod,
): Promise<CategoryLink[]> {
  const { results } = await core
    .prepare(
      `SELECT category_id, target_id FROM method_category_links
       WHERE user_id = ? AND method = ?`,
    )
    .bind(ownerId, method)
    .all<{ category_id: string; target_id: string }>();
  return (results ?? []).map((r) => ({ categoryId: r.category_id, targetId: r.target_id }));
}

/** Upsert (last-write-wins per category). */
export async function dbUpsertCategoryLink(
  core: D1Queryable,
  ownerId: string,
  method: CategoryLinkMethod,
  categoryId: string,
  targetId: string,
): Promise<void> {
  await core
    .prepare(
      `INSERT INTO method_category_links (id, user_id, method, category_id, target_id)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (user_id, method, category_id)
       DO UPDATE SET target_id = excluded.target_id,
                     updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')`,
    )
    .bind(crypto.randomUUID(), ownerId, method, categoryId, targetId)
    .run();
}

export async function dbDeleteCategoryLink(
  core: D1Queryable,
  ownerId: string,
  method: CategoryLinkMethod,
  categoryId: string,
): Promise<void> {
  await core
    .prepare(
      `DELETE FROM method_category_links
       WHERE user_id = ? AND method = ? AND category_id = ?`,
    )
    .bind(ownerId, method, categoryId)
    .run();
}

/** The method's mapping table — for prior-assignment reads and the
 *  unmapped filter (table names predate this module; envelope/zero_based
 *  carry the `_transaction` infix, the other two don't). */
const MAPPING_TABLES: Record<CategoryLinkMethod, { table: string; targetCol: string }> = {
  envelope:            { table: "envelope_transaction_mappings",   targetCol: "envelope_id" },
  zero_based:          { table: "zero_based_transaction_mappings", targetCol: "category_id" },
  fifty_thirty_twenty: { table: "fifty_thirty_twenty_mappings",    targetCol: "bucket" },
  custom:              { table: "custom_method_mappings",          targetCol: "bucket_id" },
};

/** One mapping write through the right method table, source='rule'. The row is
 *  stamped with `writerId` — the transaction's OWNER (a household partner when
 *  their own-account spend is mapped into the owner's buckets), so the spend
 *  read (keyed on (user_id, transaction_id)) finds it. The target id is always
 *  the owner's bucket; only the row's user_id varies. */
async function writeLinkedMapping(
  core: D1Queryable,
  writerId: string,
  method: CategoryLinkMethod,
  transactionId: string,
  targetId: string,
): Promise<void> {
  switch (method) {
    case "zero_based":
      await dbUpsertMapping(core, writerId, transactionId, targetId, "rule");
      break;
    case "fifty_thirty_twenty":
      // The optional categoryId here is a fifty_thirty_twenty_categories id
      // (the method's own example table), NOT the ledger category — null.
      await dbUpsertBucketMapping(core, writerId, transactionId, targetId as FiftyThirtyTwentyBucket, null, "rule");
      break;
    case "custom":
      await dbUpsertCustomMapping(core, writerId, transactionId, targetId, "rule", null);
      break;
    case "envelope":
      await dbUpsertEnvelopeMapping(core, writerId, transactionId, targetId, "rule");
      break;
  }
}

/** Batch INSERT OR IGNORE through the right method table, source='rule' —
 *  existing manual/AI rows are never clobbered. Rows are stamped `writerId`
 *  (the transaction owner); see writeLinkedMapping. */
async function insertLinkedMappings(
  core: D1Queryable,
  writerId: string,
  method: CategoryLinkMethod,
  matches: MappingRuleMatch[],
): Promise<void> {
  if (matches.length === 0) return;
  switch (method) {
    case "zero_based":
      await dbInsertAiMappings(
        core, writerId,
        matches.map((m) => ({ transactionId: m.transactionId, categoryId: m.targetId })),
        "rule",
      );
      break;
    case "fifty_thirty_twenty":
      await dbInsertAiBucketMappings(
        core, writerId,
        matches.map((m) => ({ transactionId: m.transactionId, bucket: m.targetId as FiftyThirtyTwentyBucket, categoryId: null })),
        "rule",
      );
      break;
    case "custom":
      await dbInsertAiCustomMappings(
        core, writerId,
        matches.map((m) => ({
          transactionId: m.transactionId,
          bucketId:      m.targetId,
          confidence:    1, // deterministic replay of an explicit user decision
          source:        "rule",
        })),
      );
      break;
    case "envelope":
      await dbInsertAiEnvelopeMappings(
        core, writerId,
        matches.map((m) => ({ transactionId: m.transactionId, envelopeId: m.targetId })),
        "rule",
      );
      break;
  }
}

/** The methods with a `<method>.transaction_categorized` analytics event. */
function trackLinkedCategorized(
  env: CompoundEnv,
  userId: string,
  method: CategoryLinkMethod,
  count: number,
): void {
  if (method !== "envelope" && method !== "zero_based") return;
  const event = method === "envelope"
    ? ("envelope.transaction_categorized" as const)
    : ("zero_based.transaction_categorized" as const);
  for (let i = 0; i < count; i++) {
    trackEvent(env, event, { user_id: userId, source: "rule", confidence: null });
  }
}

export interface LinkedAssignment {
  method:     CategoryLinkMethod;
  targetId:   string;
  /** Display name from the live target list — for the caller's toast. */
  targetName: string;
}

/**
 * Category-change hook: the acting user just set `categoryId` on one of
 * their transactions. If the budget's resolved method has a link for that
 * category (and the target is still live), write the method mapping too —
 * replacing any existing row — and re-stamp the embedding metadata.
 *
 * Best-effort by contract: callers wrap in try/catch and never fail the
 * category change over a link hiccup. Returns the assignment made (for the
 * web toast) or null when no link applied.
 */
export async function applyCategoryLinkForTransaction(
  env: CompoundEnv,
  core: D1Queryable,
  actingUserId: string,
  transactionId: string,
  categoryId: string,
): Promise<LinkedAssignment | null> {
  const ctx = await getMethodPageContext(env, actingUserId);
  const method = framedMethod(ctx);
  if (
    method !== "zero_based" && method !== "fifty_thirty_twenty" &&
    method !== "custom" && method !== "envelope"
  ) return null;

  const links = await dbListCategoryLinks(core, ctx.budgetOwnerId, method);
  const link = links.find((l) => l.categoryId === categoryId);
  if (!link) return null;

  // Dead target (soft-deleted/archived) → non-match, never auto-healed.
  const live = await listAssignableBuckets(env, ctx.budgetOwnerId, method);
  const target = live.find((b) => b.id === link.targetId);
  if (!target) return null;

  // The mapping ROW is keyed by the transaction's OWNER (a household partner
  // when the partner — or the owner — categorizes the partner's own-account
  // spend), so the household spend read finds it. Falls back to the acting
  // user (solo/owner case, where they're the same).
  const writerId = (await resolveHouseholdTxnOwner(env, actingUserId, transactionId)) ?? actingUserId;

  // Bucket→goal/debt links (migration 0099): a replaced assignment must
  // reverse the old bucket's auto-applied ledger row and apply the new one —
  // capture the prior assignment before the upsert overwrites it. The mapping
  // row is keyed by the transaction owner (writerId), so read the prior under it.
  let priorBucketId: string | null = null;
  if (method === "envelope" || method === "zero_based") {
    const { table, targetCol } = MAPPING_TABLES[method];
    const prior = await core
      .prepare(`SELECT ${targetCol} AS target FROM ${table} WHERE user_id = ? AND transaction_id = ? LIMIT 1`)
      .bind(writerId, transactionId)
      .first<{ target: string }>();
    priorBucketId = prior?.target ?? null;
  }

  await writeLinkedMapping(core, writerId, method, transactionId, link.targetId);
  if (method === "envelope" || method === "zero_based") {
    // Goal/debt auto-apply stays owner-scoped (targets are the owner's); it
    // reads the txn under the owner and so is a no-op for a partner's own
    // transactions in v1 — the bucket spend still counts, the linked
    // goal/debt just isn't auto-credited from the partner's charge.
    await handleBucketMappingChange(env, core, ctx.budgetOwnerId, {
      method, transactionId, priorBucketId, newBucketId: link.targetId,
    });
  }
  trackLinkedCategorized(env, actingUserId, method, 1);
  // Re-stamp the semantic-search metadata with the new bucket (best-effort).
  // Embeddings are per-user namespaced → use the transaction owner.
  void import("@/lib/budget-methods/mapping")
    .then(({ refreshTransactionEmbeddings }) =>
      refreshTransactionEmbeddings(env, writerId, [transactionId]))
    .catch((err) => log.warn("embedding_refresh_failed", { userId: actingUserId, err: String(err) }));

  return { method, targetId: link.targetId, targetName: target.name };
}

/**
 * Lazy-pass form: match the owner's links against unmapped transactions by
 * their ledger category. Pure lookup — persistence stays with the caller
 * (each method's INSERT OR IGNORE helper + event), mirroring
 * applyMappingRules. Returns [] on any failure: links are an optimization,
 * the AI pass is the safety net.
 */
export async function applyCategoryLinks(
  env: CompoundEnv,
  ownerId: string,
  method: CategoryLinkMethod,
  unmapped: Array<{ id: string }>,
  validTargetIds: ReadonlySet<string>,
  /** The user the transactions belong to — the partner when their own-account
   *  spend is mapped into the owner's buckets. Links stay owner-keyed; only the
   *  ledger read uses this. Defaults to the owner. */
  txnOwnerId: string = ownerId,
): Promise<MappingRuleMatch[]> {
  if (unmapped.length === 0 || validTargetIds.size === 0) return [];
  try {
    const links = await dbListCategoryLinks(env.DB_CORE, ownerId, method);
    const byCategory = new Map(
      links.filter((l) => validTargetIds.has(l.targetId)).map((l) => [l.categoryId, l.targetId]),
    );
    if (byCategory.size === 0) return [];

    const ledger = ledgerForUser(txnOwnerId, env);
    const matches: MappingRuleMatch[] = [];
    for (const ids of chunk(unmapped.map((t) => t.id), IN_CHUNK)) {
      const ph = ids.map(() => "?").join(",");
      const { results } = await ledger
        .prepare(
          `SELECT id, category_id FROM transactions
           WHERE user_id = ? AND id IN (${ph}) AND category_id IS NOT NULL`,
        )
        .bind(txnOwnerId, ...ids)
        .all<{ id: string; category_id: string }>();
      for (const r of results ?? []) {
        const targetId = byCategory.get(r.category_id);
        if (targetId) matches.push({ transactionId: r.id, targetId });
      }
    }
    return matches;
  } catch (err) {
    log.error("apply_failed", { userId: ownerId, method, err });
    return [];
  }
}

/**
 * Link-creation back-apply: assign the owner's other CURRENT-MONTH
 * transactions of this category that have no mapping yet (INSERT OR IGNORE).
 * Returns the transaction ids written so the caller can refresh embeddings
 * and fire events.
 */
export async function dbBackApplyCategoryLink(
  env: CompoundEnv,
  core: D1Queryable,
  ownerId: string,
  method: CategoryLinkMethod,
  categoryId: string,
  targetId: string,
): Promise<string[]> {
  const now = new Date();
  const monthStart = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}-01`;
  const { results } = await ledgerForUser(ownerId, env)
    .prepare(
      `SELECT id FROM transactions
       WHERE user_id = ? AND category_id = ? AND date >= ? AND amount_cents > 0`,
    )
    .bind(ownerId, categoryId, monthStart)
    .all<{ id: string }>();
  const candidates = (results ?? []).map((r) => r.id);
  if (candidates.length === 0) return [];

  // Unmapped only — an existing manual/AI/rule assignment is never moved by
  // a link creation (and the bucket-link apply below must only run for
  // mappings this call actually wrote).
  const { table } = MAPPING_TABLES[method];
  const mapped = new Set<string>();
  for (const ids of chunk(candidates, IN_CHUNK)) {
    const ph = ids.map(() => "?").join(",");
    const { results: rows } = await core
      .prepare(`SELECT transaction_id FROM ${table} WHERE user_id = ? AND transaction_id IN (${ph})`)
      .bind(ownerId, ...ids)
      .all<{ transaction_id: string }>();
    for (const r of rows ?? []) mapped.add(r.transaction_id);
  }
  const matches = candidates
    .filter((id) => !mapped.has(id))
    .map((id) => ({ transactionId: id, targetId }));
  await insertLinkedMappings(core, ownerId, method, matches);
  // Bucket→goal/debt links (migration 0099): previously-unmapped rows only →
  // apply-only, no reversals. Best-effort inside the helper.
  if (method === "envelope" || method === "zero_based") {
    await applyBucketLinksForNewMappings(
      env, core, ownerId, method,
      matches.map((m) => ({ transactionId: m.transactionId, bucketId: m.targetId })),
    );
  }
  return matches.map((m) => m.transactionId);
}
