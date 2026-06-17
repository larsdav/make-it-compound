/**
 * POST /api/envelope/mappings — manually assign a transaction to one of the
 * user's envelopes. A manual assign replaces any AI row (source becomes
 * 'manual', which always wins).
 *
 * DELETE /api/envelope/mappings — remove a transaction's envelope mapping
 * entirely (back to unmapped). Reverses any auto-applied goal/debt link.
 *
 * Body (both): { transactionId } (+ { envelopeId } for POST).
 */

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { apiError, unauthorized, badRequest, serverError } from "@/lib/api-error";
import { auditAction } from "@/lib/audit";
import { trackEvent } from "@/lib/analytics/events";
import { logger } from "@/lib/log";
import { openWriteSession, flushBookmark } from "@/lib/db/server-session";
import { dbUpsertEnvelopeMapping, dbInsertAiEnvelopeMappings, dbDeleteEnvelopeMapping } from "@/lib/budget-methods/envelope/setup";
import { dbLearnMappingRuleAndBackApply } from "@/lib/budget-methods/mapping-rules";
import { handleBucketMappingChange, applyBucketLinksForNewMappings } from "@/lib/budget-methods/target-links";
import { getBudgetOwnerId } from "@/lib/budget-methods/household";

const log = logger.child({ module: "api.envelope.mappings" });

const bodySchema = z.object({
  transactionId: z.string().min(1).max(128),
  envelopeId:    z.string().uuid(),
});

export async function POST(req: NextRequest) {
  const user = await getApiUser();
  if (!user) return unauthorized();

  let raw: unknown;
  try { raw = await req.json(); } catch { return badRequest("Invalid JSON"); }
  const parsed = bodySchema.safeParse(raw);
  if (!parsed.success) return badRequest("Invalid body", parsed.error.flatten());

  const env  = await getEnvAsync();
  // Household partner view (Gap 2): partners MAY categorize — the mapping is
  // written under the budget owner's user_id so the shared dashboard sees it.
  const budgetOwnerId = await getBudgetOwnerId(env, user.id);
  const core = openWriteSession(env.DB_CORE);
  try {
    // The envelope must belong to this budget (user_id filtered first) and
    // be active — soft-deleted envelopes can't receive new mappings.
    const envelope = await core
      .prepare(`SELECT id FROM envelope_buckets WHERE user_id = ? AND id = ? AND deleted_at IS NULL LIMIT 1`)
      .bind(budgetOwnerId, parsed.data.envelopeId)
      .first<{ id: string }>();
    if (!envelope) {
      return apiError(404, "Envelope not found", { code: "envelope_not_found" });
    }

    // Bucket→target links (migration 0099): a reassign away from a linked
    // envelope must reverse its auto-applied debt/goal ledger row, so capture
    // the prior assignment before the upsert replaces it.
    const prior = await core
      .prepare(`SELECT envelope_id FROM envelope_transaction_mappings WHERE user_id = ? AND transaction_id = ?`)
      .bind(budgetOwnerId, parsed.data.transactionId)
      .first<{ envelope_id: string }>();

    await dbUpsertEnvelopeMapping(core, budgetOwnerId, parsed.data.transactionId, parsed.data.envelopeId, "manual");

    // Auto-apply/reverse against any linked goal/debt — best-effort by
    // contract (never fails the mapping save), awaited for read-your-writes.
    await handleBucketMappingChange(env, core, budgetOwnerId, {
      method:        "envelope",
      transactionId: parsed.data.transactionId,
      priorBucketId: prior?.envelope_id ?? null,
      newBucketId:   parsed.data.envelopeId,
    });
    // Learn a merchant rule from this manual assign (migration 0097) and
    // back-apply it to the rest of the month. Best-effort by contract —
    // never fails the user's assignment.
    const ruleMapped: string[] = [];
    try {
      const backApplied = await dbLearnMappingRuleAndBackApply(core, env, budgetOwnerId, "envelope", {
        transactionId: parsed.data.transactionId,
        targetId:      parsed.data.envelopeId,
      });
      await dbInsertAiEnvelopeMappings(
        core, budgetOwnerId,
        backApplied.map((m) => ({ transactionId: m.transactionId, envelopeId: m.targetId })),
        "rule",
      );
      for (const m of backApplied) {
        ruleMapped.push(m.transactionId);
        trackEvent(env, "envelope.transaction_categorized", {
          user_id: user.id, source: "rule", confidence: null,
        });
      }
      // Back-apply only touches previously-UNMAPPED txns → apply-only.
      await applyBucketLinksForNewMappings(
        env, core, budgetOwnerId, "envelope",
        backApplied.map((m) => ({ transactionId: m.transactionId, bucketId: m.targetId })),
      );
    } catch (err) {
      log.warn("rule_learn_failed", { userId: user.id, err: String(err) });
    }
    // Re-stamp the semantic-search metadata with the new envelope (best-effort).
    void import("@/lib/budget-methods/mapping")
      .then(({ refreshTransactionEmbeddings }) => refreshTransactionEmbeddings(env, budgetOwnerId, [parsed.data.transactionId, ...ruleMapped]))
      .catch((err) => log.warn("embedding_refresh_failed", { userId: user.id, err: String(err) }));
    void auditAction({
      userId:       user.id,
      action:       "envelope.mapping.saved",
      resourceType: "envelope_transaction_mapping",
      resourceId:   parsed.data.transactionId,
      success:      true,
      metadata:     { envelopeId: parsed.data.envelopeId, source: "manual" },
    });
    // Attributed to the acting user (who may be a household partner), not
    // the budget owner the row is written under.
    trackEvent(env, "envelope.transaction_categorized", {
      user_id: user.id, source: "manual", confidence: null,
    });
    trackEvent(env, "dashboard.transaction_reassigned", {
      user_id: user.id, method: "envelope",
    });
    await flushBookmark(core);
    return NextResponse.json({ saved: true });
  } catch (err) {
    log.error("save_failed", { userId: user.id, err });
    return serverError();
  }
}

const deleteBodySchema = z.object({
  transactionId: z.string().min(1).max(128),
});

export async function DELETE(req: NextRequest) {
  const user = await getApiUser();
  if (!user) return unauthorized();

  let raw: unknown;
  try { raw = await req.json(); } catch { return badRequest("Invalid JSON"); }
  const parsed = deleteBodySchema.safeParse(raw);
  if (!parsed.success) return badRequest("Invalid body", parsed.error.flatten());

  const env = await getEnvAsync();
  // Household partner view (Gap 2): the mapping lives under the budget owner,
  // so a partner removes from the shared budget just like they assign.
  const budgetOwnerId = await getBudgetOwnerId(env, user.id);
  const core = openWriteSession(env.DB_CORE);
  try {
    const { priorEnvelopeId } = await dbDeleteEnvelopeMapping(core, budgetOwnerId, parsed.data.transactionId);
    if (priorEnvelopeId === null) {
      // Idempotent: nothing was mapped → success (the row is already unmapped).
      await flushBookmark(core);
      return NextResponse.json({ removed: false });
    }

    // Reverse any auto-applied goal/debt link (newBucketId null = reverse-only).
    // Best-effort by contract — never fails the removal.
    await handleBucketMappingChange(env, core, budgetOwnerId, {
      method:        "envelope",
      transactionId: parsed.data.transactionId,
      priorBucketId: priorEnvelopeId,
      newBucketId:   null,
    });

    // Re-stamp the semantic-search metadata now that the txn is unmapped.
    void import("@/lib/budget-methods/mapping")
      .then(({ refreshTransactionEmbeddings }) => refreshTransactionEmbeddings(env, budgetOwnerId, [parsed.data.transactionId]))
      .catch((err) => log.warn("embedding_refresh_failed", { userId: user.id, err: String(err) }));
    void auditAction({
      userId:       user.id,
      action:       "envelope.mapping.removed",
      resourceType: "envelope_transaction_mapping",
      resourceId:   parsed.data.transactionId,
      success:      true,
      metadata:     { priorEnvelopeId },
    });
    trackEvent(env, "dashboard.transaction_reassigned", {
      user_id: user.id, method: "envelope",
    });
    await flushBookmark(core);
    return NextResponse.json({ removed: true });
  } catch (err) {
    log.error("remove_failed", { userId: user.id, err });
    return serverError();
  }
}
