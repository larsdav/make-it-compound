/**
 * POST /api/transactions/[id]/attachments — attach a receipt/photo/PDF to a
 * transaction (2026-07-15; design: docs/receipts-attachments-plan.md).
 *
 * multipart/form-data with a `file` field (same pattern as
 * /api/coach/brand-logo). Household-scoped: attaching a receipt is budget
 * metadata, so either household member may attach to either's rows (matches
 * category/note edits). The uploader's id keys the R2 object
 * (`receipts/<uploaderId>/...`) so the account-deletion sweep erases their
 * uploads with their account.
 *
 * Type allowlist by MAGIC BYTES (JPEG/PNG/WebP/PDF). Images are re-encoded
 * to webp through the IMAGES binding — strips EXIF/GPS and any embedded
 * active content; PDFs are stored as-is after the sniff. Caps: 5 MB/file,
 * 3 files/transaction (stable code `attachment_limit`). Bytes go to the
 * PRIVATE bucket only (requirePrivateR2 throws rather than falling back).
 *
 * Web and mobile both call this REST route directly — uploads don't fit
 * Server Actions, so there is deliberately no action twin (noted in
 * specs/mobile-and-api.md).
 */

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { ledgerForUser } from "@/lib/db/ledger";
import { getHouseholdReadScope, householdScopeSql } from "@/lib/household";
import { requirePrivateR2, type R2SplitEnv } from "@/lib/r2-private";
import {
  ATTACHMENT_MAX_BYTES,
  ATTACHMENT_MAX_PER_TXN,
  attachmentR2Key,
  countAttachments,
  insertAttachment,
  listAttachments,
  sanitizeFilename,
  sniffAttachmentType,
} from "@/lib/transactions/attachments";
import { auditAction } from "@/lib/audit";
import { rateLimit } from "@/lib/rate-limit";
import { apiError, unauthorized, badRequest, notFound, rateLimited, serverError } from "@/lib/api-error";
import { logger } from "@/lib/log";

const log = logger.child({ module: "api.transactions.attachments" });

const idSchema = z.string().uuid();

/** Receipt images: readable text needs more width than an avatar, but full
 *  12MP camera frames are waste — scale-down to 1600px, quality 82. */
const IMAGE_MAX_WIDTH = 1600;
const IMAGE_QUALITY = 82;

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const user = await getApiUser();
  if (!user) return unauthorized();

  const { id } = await params;
  if (!idSchema.safeParse(id).success) return badRequest("Invalid id");

  // 20 uploads/user/hour — bounds IMAGES transform + R2 PUT cost.
  const rl = rateLimit(`txn-attachment:${user.id}`, 20, 60 * 60 * 1000);
  if (!rl.allowed) {
    const retryAfter = Math.max(1, Math.ceil((rl.resetAt - Date.now()) / 1000));
    return rateLimited(retryAfter, "Too many uploads. Try again later.");
  }

  const env = await getEnvAsync();

  // Transaction must exist within the caller's household (no existence leak).
  const scope = await getHouseholdReadScope(user.id, env);
  const sc = householdScopeSql(scope, "user_id");
  const txn = await ledgerForUser(user.id, env)
    .prepare(`SELECT id, user_id FROM transactions WHERE id = ? AND ${sc.whereClause} LIMIT 1`)
    .bind(id, ...sc.binds)
    .first<{ id: string; user_id: string }>();
  if (!txn) return notFound("Transaction not found");

  if ((await countAttachments(env, id)) >= ATTACHMENT_MAX_PER_TXN) {
    return apiError(409, `A transaction can hold up to ${ATTACHMENT_MAX_PER_TXN} attachments. Remove one first.`, {
      code: "attachment_limit",
    });
  }

  const reqType = req.headers.get("content-type") ?? "";
  if (!reqType.startsWith("multipart/form-data")) return badRequest("Expected multipart/form-data");
  const form = await req.formData();
  const file = form.get("file");
  if (!(file instanceof File)) return badRequest("Missing 'file' field");
  if (file.size === 0)         return badRequest("Empty file");
  if (file.size > ATTACHMENT_MAX_BYTES) {
    return apiError(413, "File is too large (5 MB max).", { code: "attachment_too_large" });
  }

  const original = new Uint8Array(await file.arrayBuffer());
  const sniffed = sniffAttachmentType(original);
  if (!sniffed) return badRequest("Only JPEG, PNG, WebP images and PDF files are supported");

  // Images: re-encode to webp (EXIF/GPS + any active content dropped).
  // PDFs: stored as sniffed.
  let stored: { bytes: ArrayBuffer | Uint8Array; contentType: "image/webp" | "application/pdf" };
  if (sniffed === "application/pdf") {
    stored = { bytes: original, contentType: "application/pdf" };
  } else {
    try {
      const result = await env.IMAGES
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        .input(new Blob([original as BlobPart]).stream() as any)
        .transform({ width: IMAGE_MAX_WIDTH, fit: "scale-down" })
        .output({ format: "image/webp", quality: IMAGE_QUALITY });
      stored = { bytes: await result.response().arrayBuffer(), contentType: "image/webp" };
    } catch (err) {
      log.error("images_transform_failed", { userId: user.id, transactionId: id, err });
      return serverError("Failed to process image");
    }
  }

  const attachmentId = crypto.randomUUID();
  const key = attachmentR2Key(user.id, id, attachmentId, stored.contentType);
  const initialStatus = stored.contentType === "application/pdf" ? "unsupported" : "pending";
  try {
    await requirePrivateR2(env as R2SplitEnv).put(key, stored.bytes as ArrayBuffer, {
      httpMetadata: { contentType: stored.contentType },
    });
    await insertAttachment(env, {
      id: attachmentId,
      transactionId: id,
      uploaderId: user.id,
      r2Key: key,
      filename: sanitizeFilename(file.name || "receipt"),
      contentType: stored.contentType,
      sizeBytes:
        stored.bytes instanceof Uint8Array ? stored.bytes.byteLength : stored.bytes.byteLength,
      extractionStatus: initialStatus,
    });
  } catch (err) {
    log.error("attachment_store_failed", { userId: user.id, transactionId: id, err });
    return serverError();
  }

  void auditAction({
    userId:       user.id,
    action:       "attachment.add",
    resourceType: "transaction",
    resourceId:   id,
    success:      true,
    metadata:     { attachmentId, contentType: stored.contentType },
  });

  // Receipt intelligence (0138): fire the vision pass AFTER responding —
  // the client shows the attachment immediately and picks the extraction up
  // on its next detail refetch. Opt-out/budget checks live inside the runner.
  if (initialStatus === "pending") {
    const { runReceiptExtraction } = await import("@/lib/transactions/receipt-extract");
    const { pickerCategories, getCategoriesForScope } = await import("@/lib/categories-cache");
    const { waitUntil } = await import("@/lib/cf-context");
    waitUntil(
      (async () => {
        const cats = pickerCategories(await getCategoriesForScope(scope.userIds, env));
        await runReceiptExtraction(env, {
          attachmentId,
          r2Key: key,
          contentType: stored.contentType,
          uploaderId: user.id,
          txnOwnerId: txn.user_id,
          categories: cats,
        });
      })().catch((err) => log.warn("receipt_extract_dispatch_failed", { attachmentId, err })),
    );
  }

  // 201 maps status-only (extraction is at most `pending` this instant);
  // the suggestion bundle arrives on the next detail read.
  const { buildAttachmentWire } = await import("@/lib/transactions/receipt-extract");
  const attachments = (await listAttachments(env, id)).map((a) => buildAttachmentWire(a, null, []));
  return NextResponse.json({ ok: true, attachments }, { status: 201 });
}
