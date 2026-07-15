/**
 * /api/attachments/[attachmentId] — the ONLY read + delete surface for
 * receipt attachments (2026-07-15; docs/receipts-attachments-plan.md).
 *
 *   GET    — streams the bytes from the PRIVATE bucket after a household
 *            scope check. There is never a public URL to an attachment.
 *   DELETE — uploader OR transaction owner; removes the R2 object then the
 *            metadata row.
 *
 * Household read rule: an attachment is visible when its uploader is inside
 * the caller's household (uploads are already constrained to household
 * transactions at POST time). Out-of-scope ids 404 indistinguishably.
 */

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { ledgerForUser } from "@/lib/db/ledger";
import { getHouseholdReadScope } from "@/lib/household";
import { deleteAttachment, getAttachmentBody, getAttachmentRow } from "@/lib/transactions/attachments";
import { auditAction } from "@/lib/audit";
import { detectUnauthorizedAccess } from "@/lib/anomaly";
import { unauthorized, badRequest, notFound, serverError, forbidden } from "@/lib/api-error";
import { logger } from "@/lib/log";

const log = logger.child({ module: "api.attachments" });

const idSchema = z.string().uuid();

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ attachmentId: string }> },
) {
  const user = await getApiUser();
  if (!user) return unauthorized();

  const { attachmentId } = await params;
  if (!idSchema.safeParse(attachmentId).success) return badRequest("Invalid id");

  const env = await getEnvAsync();
  const row = await getAttachmentRow(env, attachmentId);
  if (!row) return notFound("Attachment not found");

  const scope = await getHouseholdReadScope(user.id, env);
  if (!scope.userIds.includes(row.user_id)) {
    void detectUnauthorizedAccess({ requestingUserId: user.id, targetResourceId: attachmentId, resourceType: "attachment" });
    return notFound("Attachment not found");
  }

  const body = await getAttachmentBody(env, row.r2_key);
  if (!body) {
    log.warn("attachment_object_missing", { attachmentId, key: row.r2_key });
    return notFound("Attachment not found");
  }

  return new NextResponse(body.body as unknown as BodyInit, {
    headers: {
      "Content-Type": row.content_type,
      "Content-Length": String(row.size_bytes),
      "Content-Disposition": `inline; filename="${row.filename.replace(/"/g, "")}"`,
      // Sensitive financial document: never shared-cache it; short private
      // cache keeps thumbnail grids snappy without a stale-delete window.
      "Cache-Control": "private, max-age=300",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

export async function DELETE(
  _req: NextRequest,
  { params }: { params: Promise<{ attachmentId: string }> },
) {
  const user = await getApiUser();
  if (!user) return unauthorized();

  const { attachmentId } = await params;
  if (!idSchema.safeParse(attachmentId).success) return badRequest("Invalid id");

  const env = await getEnvAsync();
  const row = await getAttachmentRow(env, attachmentId);
  if (!row) return notFound("Attachment not found");

  const scope = await getHouseholdReadScope(user.id, env);
  if (!scope.userIds.includes(row.user_id)) {
    void detectUnauthorizedAccess({ requestingUserId: user.id, targetResourceId: attachmentId, resourceType: "attachment" });
    return notFound("Attachment not found");
  }

  // Uploader may always remove their own upload; otherwise the caller must
  // OWN the transaction the receipt is attached to (a member can't strip
  // receipts off a sibling's row they didn't upload).
  if (row.user_id !== user.id) {
    const txn = await ledgerForUser(user.id, env)
      .prepare(`SELECT user_id FROM transactions WHERE id = ? LIMIT 1`)
      .bind(row.transaction_id)
      .first<{ user_id: string }>();
    if (!txn || txn.user_id !== user.id) {
      return forbidden("Only the uploader or the transaction's owner can remove this attachment");
    }
  }

  try {
    await deleteAttachment(env, row);
  } catch (err) {
    log.error("attachment_delete_failed", { attachmentId, err });
    return serverError();
  }

  void auditAction({
    userId:       user.id,
    action:       "attachment.delete",
    resourceType: "transaction",
    resourceId:   row.transaction_id,
    success:      true,
    metadata:     { attachmentId },
  });

  return NextResponse.json({ ok: true });
}
