/**
 * /api/receipts/inbox/[inboxId]
 *   GET    — stream the receipt bytes (thumbnail/preview; auth-gated,
 *            household-scoped, private bucket — same rules as
 *            /api/attachments/[id])
 *   DELETE — dismiss: hard-deletes the R2 object + row
 */

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { getHouseholdReadScope } from "@/lib/household";
import { getAttachmentBody } from "@/lib/transactions/attachments";
import { getInboxRow, dismissInboxReceipt } from "@/lib/transactions/receipt-inbox";
import { auditAction } from "@/lib/audit";
import { unauthorized, badRequest, notFound, serverError } from "@/lib/api-error";

const idSchema = z.string().uuid();

async function loadScopedRow(userId: string, inboxId: string) {
  const env = await getEnvAsync();
  const row = await getInboxRow(env, inboxId);
  if (!row || row.status !== "unmatched") return { env, row: null };
  const scope = await getHouseholdReadScope(userId, env);
  if (!scope.userIds.includes(row.user_id)) return { env, row: null };
  return { env, row };
}

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ inboxId: string }> },
) {
  const user = await getApiUser();
  if (!user) return unauthorized();
  const { inboxId } = await params;
  if (!idSchema.safeParse(inboxId).success) return badRequest("Invalid id");

  const { env, row } = await loadScopedRow(user.id, inboxId);
  if (!row) return notFound("Receipt not found");

  const body = await getAttachmentBody(env, row.r2_key);
  if (!body) return notFound("Receipt not found");
  return new NextResponse(body.body as unknown as BodyInit, {
    headers: {
      "Content-Type": row.content_type,
      "Content-Length": String(row.size_bytes),
      "Content-Disposition": `inline; filename="${row.filename.replace(/"/g, "")}"`,
      "Cache-Control": "private, max-age=300",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

export async function DELETE(
  _req: NextRequest,
  { params }: { params: Promise<{ inboxId: string }> },
) {
  const user = await getApiUser();
  if (!user) return unauthorized();
  const { inboxId } = await params;
  if (!idSchema.safeParse(inboxId).success) return badRequest("Invalid id");

  const { env, row } = await loadScopedRow(user.id, inboxId);
  if (!row) return notFound("Receipt not found");

  try {
    await dismissInboxReceipt(env, row);
  } catch {
    return serverError();
  }
  void auditAction({
    userId: user.id,
    action: "attachment.delete",
    resourceType: "receipt_inbox",
    resourceId: inboxId,
    success: true,
  });
  return NextResponse.json({ ok: true });
}
