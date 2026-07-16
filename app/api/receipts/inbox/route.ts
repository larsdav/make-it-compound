/**
 * /api/receipts/inbox — capture-first receipts (migration 0139).
 *
 *   POST — multipart `file` upload with NO transaction chosen. Same
 *          sniff→webp pipeline as per-transaction attachments; the vision
 *          pass fires via waitUntil and match candidates appear on the next
 *          GET. 20 unmatched per household max (`inbox_full`).
 *   GET  — the household's unmatched receipts, each with its extraction
 *          summary and up to 3 suggested transaction matches (amount within
 *          ±max($1,2%), date ±3 days). Matching is user-confirmed only.
 *
 * Web + mobile both call these REST routes (no Server-Action twin — same
 * rationale as attachments; specs/mobile-and-api.md).
 */

import { NextResponse, type NextRequest } from "next/server";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync, waitUntil } from "@/lib/cf-context";
import { getHouseholdReadScope } from "@/lib/household";
import { requirePrivateR2, type R2SplitEnv } from "@/lib/r2-private";
import { prepareReceiptUpload, sanitizeFilename } from "@/lib/transactions/attachments";
import {
  inboxR2Key,
  insertInboxReceipt,
  listUnmatchedInbox,
  findMatchCandidates,
  type InboxRow,
} from "@/lib/transactions/receipt-inbox";
import { dispatchReceiptExtraction, parseStoredExtraction } from "@/lib/transactions/receipt-extract";
import { getCategoriesForScope, pickerCategories } from "@/lib/categories-cache";
import { auditAction } from "@/lib/audit";
import { rateLimit } from "@/lib/rate-limit";
import { apiError, unauthorized, badRequest, rateLimited, serverError } from "@/lib/api-error";
import { logger } from "@/lib/log";

const log = logger.child({ module: "api.receipts.inbox" });

const MAX_UNMATCHED = 20;

/** Lean wire shape for one inbox receipt (list + the strip UI). */
async function toWire(env: Awaited<ReturnType<typeof getEnvAsync>>, callerId: string, scope: Awaited<ReturnType<typeof getHouseholdReadScope>>, row: InboxRow) {
  const extraction = parseStoredExtraction(row.extraction_json);
  const candidates = await findMatchCandidates(env, callerId, scope, row).catch((err) => {
    log.warn("inbox_candidates_failed", { id: row.id, err });
    return [];
  });
  return {
    id: row.id,
    filename: row.filename,
    contentType: row.content_type,
    createdAt: row.created_at,
    extraction: row.extraction_status
      ? {
          status: row.extraction_status,
          merchant: extraction?.merchant ?? null,
          date: extraction?.date ?? null,
          totalCents: extraction?.totalCents ?? null,
        }
      : undefined,
    candidates,
  };
}

export async function GET(_req: NextRequest) {
  const user = await getApiUser();
  if (!user) return unauthorized();
  const env = await getEnvAsync();
  const scope = await getHouseholdReadScope(user.id, env);
  const rows = await listUnmatchedInbox(env, scope);
  const receipts = await Promise.all(rows.map((r) => toWire(env, user.id, scope, r)));
  return NextResponse.json({ receipts });
}

export async function POST(req: NextRequest) {
  const user = await getApiUser();
  if (!user) return unauthorized();

  const rl = rateLimit(`receipt-inbox:${user.id}`, 20, 60 * 60 * 1000);
  if (!rl.allowed) {
    const retryAfter = Math.max(1, Math.ceil((rl.resetAt - Date.now()) / 1000));
    return rateLimited(retryAfter, "Too many uploads. Try again later.");
  }

  const env = await getEnvAsync();
  const scope = await getHouseholdReadScope(user.id, env);

  const existing = await listUnmatchedInbox(env, scope);
  if (existing.length >= MAX_UNMATCHED) {
    return apiError(409, "Your receipt inbox is full — match or dismiss some receipts first.", { code: "inbox_full" });
  }

  const reqType = req.headers.get("content-type") ?? "";
  if (!reqType.startsWith("multipart/form-data")) return badRequest("Expected multipart/form-data");
  const form = await req.formData();
  const file = form.get("file");
  if (!(file instanceof File)) return badRequest("Missing 'file' field");

  const stored = await prepareReceiptUpload(env, file);
  if (!stored.ok) {
    if (stored.code === "attachment_too_large") return apiError(413, stored.error, { code: stored.code });
    if (stored.code === "processing_failed")    return serverError(stored.error);
    return badRequest(stored.error);
  }

  const inboxId = crypto.randomUUID();
  const key = inboxR2Key(user.id, inboxId, stored.contentType);
  // AI extraction is Plus-gated (2026-07-15): capture stays free — the
  // receipt stores and can be matched to any transaction by hand — but the
  // model pass (and therefore the auto-suggested matches, which key off
  // the extracted total) only runs for Plus households. NULL = never
  // scanned; an upgrade later makes existing rows scannable.
  const { isPlusTier } = await import("@/lib/billing/tier");
  const plus = await isPlusTier(user.id, env);
  const initialStatus = plus ? "pending" : null;
  try {
    await requirePrivateR2(env as R2SplitEnv).put(key, stored.bytes as ArrayBuffer, {
      httpMetadata: { contentType: stored.contentType },
    });
    await insertInboxReceipt(env, {
      id: inboxId,
      userId: user.id,
      r2Key: key,
      filename: sanitizeFilename(file.name || "receipt"),
      contentType: stored.contentType,
      sizeBytes: stored.sizeBytes,
      extractionStatus: initialStatus,
    });
  } catch (err) {
    log.error("inbox_store_failed", { userId: user.id, err });
    return serverError();
  }

  void auditAction({
    userId: user.id,
    action: "attachment.add",
    resourceType: "receipt_inbox",
    resourceId: inboxId,
    success: true,
    metadata: { contentType: stored.contentType, inbox: true },
  });

  if (initialStatus === "pending") {
    // Dispatch to the CONSUMER worker (2026-07-15d) — see the attachments
    // route; awaits only the handoff ACK.
    const cats = pickerCategories(await getCategoriesForScope(scope.userIds, env));
    await dispatchReceiptExtraction(env, {
      attachmentId: inboxId,
      r2Key: key,
      contentType: stored.contentType,
      uploaderId: user.id,
      txnOwnerId: user.id,
      categories: cats,
      table: "receipt_inbox",
    });
  }

  return NextResponse.json(
    { ok: true, receipt: { id: inboxId, filename: sanitizeFilename(file.name || "receipt"), contentType: stored.contentType, createdAt: new Date().toISOString(), ...(initialStatus ? { extraction: { status: initialStatus } } : {}), candidates: [] } },
    { status: 201 },
  );
}
