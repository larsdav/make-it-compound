/**
 * POST /api/attachments/[attachmentId]/extract — (re)run the receipt vision
 * pass for one attachment (2026-07-15, migration 0138).
 *
 * For attachments uploaded before receipt intelligence existed (NULL
 * status), transient failures (`failed`), or a re-scan after the user
 * changed their categories. Images only (PDFs stay `unsupported`). Runs
 * INLINE (the caller wants the fresh result) — opt-out and the AI budget
 * breaker are enforced inside the runner. Same household scope + no-leak
 * 404 rules as the sibling GET.
 */

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { ledgerForUser } from "@/lib/db/ledger";
import { getHouseholdReadScope } from "@/lib/household";
import { getAttachmentRow, listAttachments } from "@/lib/transactions/attachments";
import { runReceiptExtraction, buildAttachmentWire } from "@/lib/transactions/receipt-extract";
import { getCategoriesForScope, pickerCategories } from "@/lib/categories-cache";
import { rateLimit } from "@/lib/rate-limit";
import { apiError, unauthorized, badRequest, notFound, rateLimited } from "@/lib/api-error";

const idSchema = z.string().uuid();

export async function POST(
  _req: NextRequest,
  { params }: { params: Promise<{ attachmentId: string }> },
) {
  const user = await getApiUser();
  if (!user) return unauthorized();

  const { attachmentId } = await params;
  if (!idSchema.safeParse(attachmentId).success) return badRequest("Invalid id");

  // 10 re-scans per user per hour — each is up to ~2 vision-model calls.
  const rl = rateLimit(`receipt-extract:${user.id}`, 10, 60 * 60 * 1000);
  if (!rl.allowed) {
    const retryAfter = Math.max(1, Math.ceil((rl.resetAt - Date.now()) / 1000));
    return rateLimited(retryAfter, "Too many scans. Try again later.");
  }

  const env = await getEnvAsync();
  const row = await getAttachmentRow(env, attachmentId);
  if (!row) return notFound("Attachment not found");

  const scope = await getHouseholdReadScope(user.id, env);
  if (!scope.userIds.includes(row.user_id)) return notFound("Attachment not found");

  // Images AND PDFs are both scannable (2026-07-15b: digital PDFs go
  // through the text-layer path; scanned PDFs come back `unsupported`).
  if (!row.content_type.startsWith("image/") && row.content_type !== "application/pdf") {
    return apiError(400, "This file type can't be scanned.", { code: "extract_unsupported" });
  }

  const txn = await ledgerForUser(user.id, env)
    .prepare(`SELECT user_id, amount_cents, category_id FROM transactions WHERE id = ? LIMIT 1`)
    .bind(row.transaction_id)
    .first<{ user_id: string; amount_cents: number; category_id: string | null }>();
  if (!txn) return notFound("Attachment not found");

  const active = pickerCategories(await getCategoriesForScope(scope.userIds, env));
  await runReceiptExtraction(env, {
    attachmentId,
    r2Key: row.r2_key,
    contentType: row.content_type,
    uploaderId: user.id,
    txnOwnerId: txn.user_id,
    categories: active,
  });

  // Return the refreshed wire attachment (with suggestions when done).
  const metas = await listAttachments(env, row.transaction_id);
  const meta = metas.find((m) => m.id === attachmentId);
  if (!meta) return notFound("Attachment not found");
  const { results: splitRows } = await env.DB_CORE
    .prepare(`SELECT 1 AS hit FROM transaction_splits WHERE transaction_id = ? LIMIT 1`)
    .bind(row.transaction_id)
    .all<{ hit: number }>();
  const wire = buildAttachmentWire(
    meta,
    { amountCents: txn.amount_cents, categoryId: txn.category_id, hasSplits: (splitRows?.length ?? 0) > 0 },
    active,
  );
  return NextResponse.json({ ok: true, attachment: wire });
}
