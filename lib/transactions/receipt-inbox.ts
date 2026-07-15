/**
 * Receipt Inbox (migration 0139) — capture-first receipts. A user
 * photographs/uploads a receipt with NO transaction chosen; the 0138 vision
 * pass runs on it, and this module finds the transactions it likely belongs
 * to (amount within ±max($1, 2%), posting date within ±3 days, expenses
 * only, household-scoped, not already at the attachment cap). Matching is
 * ALWAYS user-confirmed — the server suggests, the user taps.
 *
 * Lifecycle: objects live under receipts/<userId>/inbox/<id>.<ext> (inside
 * the deletion sweep's receipts/<userId>/ prefix); rows cascade off
 * profiles. On match, a transaction_attachments row is created pointing at
 * the SAME R2 object (no copy) with the extraction carried over, and the
 * inbox row flips to 'matched' (kept, never re-listed — the attachment row
 * owns the object's lifecycle from then on). Dismiss hard-deletes object +
 * row.
 */

import type { CompoundEnv } from "@/lib/db/env";
import { ledgerForUser } from "@/lib/db/ledger";
import { householdScopeSql, type HouseholdReadScope } from "@/lib/household";
import { requirePrivateR2, type R2SplitEnv } from "@/lib/r2-private";
import {
  ATTACHMENT_MAX_PER_TXN,
  countAttachments,
  insertAttachment,
  type AttachmentContentType,
} from "@/lib/transactions/attachments";
import { parseStoredExtraction } from "@/lib/transactions/receipt-extract";
import { logger } from "@/lib/log";

const log = logger.child({ module: "transactions.receipt-inbox" });

/** How far a candidate's |amount| may sit from the extracted total. */
function amountTolerance(totalCents: number): number {
  return Math.max(100, Math.round(totalCents * 0.02));
}
/** Days either side of the receipt date a candidate may post. */
const DATE_WINDOW_DAYS = 3;
/** Suggestions shown per receipt. */
const MAX_CANDIDATES = 3;

export interface InboxRow {
  id:                string;
  user_id:           string;
  r2_key:            string;
  filename:          string;
  content_type:      string;
  size_bytes:        number;
  extraction_status: string | null;
  extraction_json:   string | null;
  status:            "unmatched" | "matched" | "dismissed";
  created_at:        string;
}

export interface InboxMatchCandidate {
  transactionId: string;
  date:          string;
  name:          string;
  amountCents:   number;
  accountId:     string;
}

export function inboxR2Key(userId: string, inboxId: string, contentType: AttachmentContentType): string {
  const ext = contentType === "application/pdf" ? "pdf" : "webp";
  return `receipts/${userId}/inbox/${inboxId}.${ext}`;
}

export async function insertInboxReceipt(
  env: CompoundEnv,
  args: {
    id: string; userId: string; r2Key: string; filename: string;
    contentType: string; sizeBytes: number; extractionStatus: string | null;
  },
): Promise<void> {
  await env.DB_CORE
    .prepare(
      `INSERT INTO receipt_inbox
         (id, user_id, r2_key, filename, content_type, size_bytes, extraction_status)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(args.id, args.userId, args.r2Key, args.filename, args.contentType, args.sizeBytes, args.extractionStatus)
    .run();
}

/** Unmatched receipts for the whole household, newest first. A partner can
 *  match a receipt onto either member's transactions, so both see the strip. */
export async function listUnmatchedInbox(env: CompoundEnv, scope: HouseholdReadScope): Promise<InboxRow[]> {
  const sc = householdScopeSql(scope, "user_id");
  const { results } = await env.DB_CORE
    .prepare(
      `SELECT * FROM receipt_inbox
       WHERE ${sc.whereClause} AND status = 'unmatched'
       ORDER BY created_at DESC LIMIT 20`,
    )
    .bind(...sc.binds)
    .all<InboxRow>();
  return results ?? [];
}

export async function getInboxRow(env: CompoundEnv, id: string): Promise<InboxRow | null> {
  return await env.DB_CORE
    .prepare(`SELECT * FROM receipt_inbox WHERE id = ? LIMIT 1`)
    .bind(id)
    .first<InboxRow>();
}

/**
 * Candidate transactions for one extracted receipt: expenses in the
 * household whose |amount| sits within tolerance of the extracted total and
 * whose date is within ±3 days of the receipt date. Receipts without a
 * usable total return [] (the client offers manual pick / new transaction).
 */
export async function findMatchCandidates(
  env: CompoundEnv,
  callerId: string,
  scope: HouseholdReadScope,
  row: InboxRow,
): Promise<InboxMatchCandidate[]> {
  const extraction = parseStoredExtraction(row.extraction_json);
  const total = extraction?.totalCents ?? null;
  if (!total || total <= 0) return [];

  const tol = amountTolerance(total);
  // Receipt date when read; else the upload day (receipts usually get
  // photographed near purchase time).
  const anchor = extraction?.date ?? row.created_at.slice(0, 10);
  const anchorDate = new Date(`${anchor}T00:00:00Z`);
  if (Number.isNaN(anchorDate.getTime())) return [];
  const from = new Date(anchorDate); from.setUTCDate(from.getUTCDate() - DATE_WINDOW_DAYS);
  const to = new Date(anchorDate);   to.setUTCDate(to.getUTCDate() + DATE_WINDOW_DAYS);
  const fromStr = from.toISOString().slice(0, 10);
  const toStr = to.toISOString().slice(0, 10);

  const sc = householdScopeSql(scope, "user_id");
  const { results } = await ledgerForUser(callerId, env)
    .prepare(
      `SELECT id, date, name, merchant_name, merchant_name_normalized, amount_cents, account_id
       FROM transactions
       WHERE ${sc.whereClause}
         AND amount_cents BETWEEN ? AND ?
         AND date BETWEEN ? AND ?
       ORDER BY ABS(amount_cents - ?) ASC, date DESC
       LIMIT ${MAX_CANDIDATES + 3}`,
    )
    .bind(...sc.binds, total - tol, total + tol, fromStr, toStr, total)
    .all<{
      id: string; date: string; name: string; merchant_name: string | null;
      merchant_name_normalized: string | null; amount_cents: number; account_id: string;
    }>();

  // Drop candidates already at the attachment cap (rare — sequential checks
  // over ≤6 rows beat a join here).
  const out: InboxMatchCandidate[] = [];
  for (const t of results ?? []) {
    if (out.length >= MAX_CANDIDATES) break;
    if ((await countAttachments(env, t.id).catch(() => 0)) >= ATTACHMENT_MAX_PER_TXN) continue;
    out.push({
      transactionId: t.id,
      date: t.date,
      name: t.merchant_name_normalized || t.merchant_name || t.name,
      amountCents: t.amount_cents,
      accountId: t.account_id,
    });
  }
  return out;
}

/**
 * Attach an inbox receipt to a transaction: creates the
 * transaction_attachments row pointing at the SAME R2 object (extraction
 * carried over) and flips the inbox row to matched. Caller has already
 * verified the transaction is in the household and under the cap.
 */
export async function matchInboxReceipt(
  env: CompoundEnv,
  row: InboxRow,
  transactionId: string,
): Promise<{ attachmentId: string }> {
  const attachmentId = crypto.randomUUID();
  await insertAttachment(env, {
    id: attachmentId,
    transactionId,
    uploaderId: row.user_id,
    r2Key: row.r2_key,
    filename: row.filename,
    contentType: row.content_type as AttachmentContentType,
    sizeBytes: row.size_bytes,
    extractionStatus: row.extraction_status,
  });
  // Carry the extraction so suggestions appear on the detail page instantly.
  if (row.extraction_json) {
    await env.DB_CORE
      .prepare(`UPDATE transaction_attachments SET extraction_json = ? WHERE id = ?`)
      .bind(row.extraction_json, attachmentId)
      .run();
  }
  await env.DB_CORE
    .prepare(`UPDATE receipt_inbox SET status = 'matched', matched_attachment_id = ? WHERE id = ?`)
    .bind(attachmentId, row.id)
    .run();
  return { attachmentId };
}

/** Dismiss = hard-delete: R2 object first (best-effort), then the row. */
export async function dismissInboxReceipt(env: CompoundEnv, row: InboxRow): Promise<void> {
  await requirePrivateR2(env as R2SplitEnv)
    .delete(row.r2_key)
    .catch((err) => log.warn("inbox_r2_delete_failed", { key: row.r2_key, err }));
  await env.DB_CORE.prepare(`DELETE FROM receipt_inbox WHERE id = ?`).bind(row.id).run();
}
