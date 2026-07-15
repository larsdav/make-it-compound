/**
 * POST /api/receipts/inbox/[inboxId]/match — attach an inbox receipt to a
 * transaction the USER picked (usually one of the server's candidates, but
 * any household transaction is accepted). Creates the
 * transaction_attachments row pointing at the same R2 object, carries the
 * extraction over (suggestions appear on the detail page immediately), and
 * flips the inbox row to matched. Cap enforced (`attachment_limit`).
 */

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { ledgerForUser } from "@/lib/db/ledger";
import { getHouseholdReadScope, householdScopeSql } from "@/lib/household";
import { ATTACHMENT_MAX_PER_TXN, countAttachments } from "@/lib/transactions/attachments";
import { getInboxRow, matchInboxReceipt } from "@/lib/transactions/receipt-inbox";
import { auditAction } from "@/lib/audit";
import { apiError, unauthorized, badRequest, notFound, serverError } from "@/lib/api-error";
import { logger } from "@/lib/log";

const log = logger.child({ module: "api.receipts.inbox.match" });

const idSchema = z.string().uuid();
const bodySchema = z.object({ transactionId: z.string().uuid() });

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ inboxId: string }> },
) {
  const user = await getApiUser();
  if (!user) return unauthorized();
  const { inboxId } = await params;
  if (!idSchema.safeParse(inboxId).success) return badRequest("Invalid id");

  let raw: unknown;
  try { raw = await req.json(); } catch { return badRequest("Invalid JSON"); }
  const parsed = bodySchema.safeParse(raw);
  if (!parsed.success) return badRequest("Invalid body", parsed.error.flatten());
  const { transactionId } = parsed.data;

  const env = await getEnvAsync();
  const row = await getInboxRow(env, inboxId);
  if (!row || row.status !== "unmatched") return notFound("Receipt not found");

  const scope = await getHouseholdReadScope(user.id, env);
  if (!scope.userIds.includes(row.user_id)) return notFound("Receipt not found");

  // The target transaction must be in the household (no existence leak).
  const sc = householdScopeSql(scope, "user_id");
  const txn = await ledgerForUser(user.id, env)
    .prepare(`SELECT id FROM transactions WHERE id = ? AND ${sc.whereClause} LIMIT 1`)
    .bind(transactionId, ...sc.binds)
    .first<{ id: string }>();
  if (!txn) return notFound("Transaction not found");

  if ((await countAttachments(env, transactionId)) >= ATTACHMENT_MAX_PER_TXN) {
    return apiError(409, `That transaction already holds ${ATTACHMENT_MAX_PER_TXN} attachments.`, {
      code: "attachment_limit",
    });
  }

  let attachmentId: string;
  try {
    ({ attachmentId } = await matchInboxReceipt(env, row, transactionId));
  } catch (err) {
    log.error("inbox_match_failed", { inboxId, transactionId, err });
    return serverError();
  }

  void auditAction({
    userId: user.id,
    action: "attachment.add",
    resourceType: "transaction",
    resourceId: transactionId,
    success: true,
    metadata: { attachmentId, matchedFromInbox: inboxId },
  });

  return NextResponse.json({ ok: true, attachmentId, transactionId });
}
