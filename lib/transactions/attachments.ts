/**
 * Receipt/photo attachments on transactions (migration 0137) — the shared
 * layer behind the upload/stream/delete REST routes, the detail payload's
 * `attachments` field, and the manual-delete cascade. Design doc:
 * docs/receipts-attachments-plan.md.
 *
 * Contracts (enforce in review):
 *   • Bytes live ONLY in the PRIVATE bucket (`requirePrivateR2` — throws
 *     rather than falling back to the public bucket), keyed
 *     `receipts/<uploaderId>/<transactionId>/<attachmentId>.<ext>`. The
 *     uploader-first prefix is what the account-deletion sweep erases
 *     (lib/lifecycle/deletion.ts) — never re-key without updating it.
 *   • Metadata rows in DB_CORE `transaction_attachments` (cross-DB parent,
 *     same pattern as transaction_splits); rows cascade off profiles.
 *   • Type allowlist is enforced by MAGIC BYTES, never the client header.
 *     Images are ADDITIONALLY re-encoded to webp by the caller (IMAGES
 *     binding) before reaching `insertAttachment`, which strips EXIF/GPS and
 *     any active content; PDFs are stored as-is after the sniff.
 *   • Caps: 5 MB/file, 3 files/transaction.
 */

import type { CompoundEnv } from "@/lib/db/env";
import { requirePrivateR2, r2GetPrivate, type R2SplitEnv } from "@/lib/r2-private";
import { logger } from "@/lib/log";

const log = logger.child({ module: "transactions.attachments" });

export const ATTACHMENT_MAX_BYTES = 5 * 1024 * 1024;
export const ATTACHMENT_MAX_PER_TXN = 3;

export type AttachmentContentType =
  | "image/jpeg"
  | "image/png"
  | "image/webp"
  | "application/pdf";

const EXT: Record<AttachmentContentType, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "application/pdf": "pdf",
};

export interface AttachmentMeta {
  id:          string;
  filename:    string;
  contentType: string;
  sizeBytes:   number;
  createdAt:   string;
  /** Receipt-intelligence state (0138). Null = pre-0138 row, never attempted. */
  extractionStatus: string | null;
  /** Raw stored ReceiptExtraction JSON — parse via
   *  receipt-extract.ts, never exposed on the wire directly. */
  extractionJson: string | null;
}

interface AttachmentRow {
  id:             string;
  transaction_id: string;
  user_id:        string;
  r2_key:         string;
  filename:       string;
  content_type:   string;
  size_bytes:     number;
  created_at:     string;
  /** 0138 columns — present via getAttachmentRow's SELECT * . */
  extraction_status: string | null;
  extraction_json:   string | null;
}

/**
 * Identify the REAL type from the file's leading bytes. Returns null for
 * anything outside the allowlist (SVG, HEIC, zip-disguised-as-png, …).
 *   JPEG  FF D8 FF · PNG 89 50 4E 47 0D 0A 1A 0A · WEBP "RIFF"…"WEBP"
 *   PDF   "%PDF-"
 */
export function sniffAttachmentType(bytes: Uint8Array): AttachmentContentType | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 &&
    bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a
  ) return "image/png";
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
    bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
  ) return "image/webp";
  if (
    bytes.length >= 5 &&
    bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46 && bytes[4] === 0x2d
  ) return "application/pdf";
  return null;
}

/** Display-name hygiene: strip path segments + control chars, cap length.
 *  The stored object key never uses this — it's cosmetic only. */
export function sanitizeFilename(raw: string): string {
  const base = raw.split(/[/\\]/).pop() ?? "receipt";
   
  const clean = base.replace(/[\u0000-\u001f\u007f]/g, "").trim();
  return (clean || "receipt").slice(0, 120);
}

export function attachmentR2Key(
  uploaderId: string,
  transactionId: string,
  attachmentId: string,
  contentType: AttachmentContentType,
): string {
  return `receipts/${uploaderId}/${transactionId}/${attachmentId}.${EXT[contentType]}`;
}

/** Receipt images: readable text needs more width than an avatar, but full
 *  12MP camera frames are waste — scale-down to 1600px, quality 82. */
const IMAGE_MAX_WIDTH = 1600;
const IMAGE_QUALITY = 82;

/**
 * Shared upload pipeline for BOTH the per-transaction attachments route and
 * the receipt-inbox route: magic-byte sniff → images re-encoded to webp via
 * IMAGES (EXIF/GPS + active content stripped) → PDFs stored as sniffed.
 * Returns null with a user-ready `error` when the file isn't acceptable.
 */
export async function prepareReceiptUpload(
  env: CompoundEnv,
  file: File,
): Promise<
  | { ok: true; bytes: ArrayBuffer | Uint8Array; contentType: "image/webp" | "application/pdf"; sizeBytes: number }
  | { ok: false; error: string; code: "attachment_too_large" | "attachment_type" | "attachment_empty" | "processing_failed" }
> {
  if (file.size === 0) return { ok: false, error: "Empty file", code: "attachment_empty" };
  if (file.size > ATTACHMENT_MAX_BYTES) {
    return { ok: false, error: "File is too large (5 MB max).", code: "attachment_too_large" };
  }
  const original = new Uint8Array(await file.arrayBuffer());
  const sniffed = sniffAttachmentType(original);
  if (!sniffed) {
    return { ok: false, error: "Only JPEG, PNG, WebP images and PDF files are supported", code: "attachment_type" };
  }
  if (sniffed === "application/pdf") {
    return { ok: true, bytes: original, contentType: "application/pdf", sizeBytes: original.byteLength };
  }
  try {
    const result = await env.IMAGES
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      .input(new Blob([original as BlobPart]).stream() as any)
      .transform({ width: IMAGE_MAX_WIDTH, fit: "scale-down" })
      .output({ format: "image/webp", quality: IMAGE_QUALITY });
    const bytes = await result.response().arrayBuffer();
    return { ok: true, bytes, contentType: "image/webp", sizeBytes: bytes.byteLength };
  } catch (err) {
    log.error("images_transform_failed", { err });
    return { ok: false, error: "Failed to process image", code: "processing_failed" };
  }
}

/** Batched attachment counts for a page of transactions — one grouped query
 *  (drives the list rows' paperclip badge). Empty input → empty map. */
export async function countAttachmentsForTransactions(
  env: CompoundEnv,
  transactionIds: string[],
): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  if (transactionIds.length === 0) return out;
  // D1 bound-param headroom (~90) — chunk like the budget route does.
  for (let i = 0; i < transactionIds.length; i += 80) {
    const chunk = transactionIds.slice(i, i + 80);
    const ph = chunk.map(() => "?").join(",");
    const { results } = await env.DB_CORE
      .prepare(
        `SELECT transaction_id, COUNT(*) AS cnt FROM transaction_attachments
         WHERE transaction_id IN (${ph}) GROUP BY transaction_id`,
      )
      .bind(...chunk)
      .all<{ transaction_id: string; cnt: number }>();
    for (const r of results ?? []) out.set(r.transaction_id, r.cnt);
  }
  return out;
}

export async function countAttachments(env: CompoundEnv, transactionId: string): Promise<number> {
  const row = await env.DB_CORE
    .prepare(`SELECT COUNT(*) AS cnt FROM transaction_attachments WHERE transaction_id = ?`)
    .bind(transactionId)
    .first<{ cnt: number }>();
  return row?.cnt ?? 0;
}

/** Attachments for one transaction, oldest first (upload order). */
export async function listAttachments(env: CompoundEnv, transactionId: string): Promise<AttachmentMeta[]> {
  const { results } = await env.DB_CORE
    .prepare(
      `SELECT id, filename, content_type, size_bytes, created_at,
              extraction_status, extraction_json
       FROM transaction_attachments WHERE transaction_id = ? ORDER BY created_at ASC, id ASC`,
    )
    .bind(transactionId)
    .all<Pick<AttachmentRow, "id" | "filename" | "content_type" | "size_bytes" | "created_at"> & {
      extraction_status: string | null;
      extraction_json: string | null;
    }>();
  return (results ?? []).map((r) => ({
    id:          r.id,
    filename:    r.filename,
    contentType: r.content_type,
    sizeBytes:   r.size_bytes,
    createdAt:   r.created_at,
    extractionStatus: r.extraction_status,
    extractionJson:   r.extraction_json,
  }));
}

/** Full row lookup for the stream/delete routes. Caller enforces scope. */
export async function getAttachmentRow(env: CompoundEnv, attachmentId: string): Promise<AttachmentRow | null> {
  return await env.DB_CORE
    .prepare(`SELECT * FROM transaction_attachments WHERE id = ? LIMIT 1`)
    .bind(attachmentId)
    .first<AttachmentRow>();
}

export async function insertAttachment(
  env: CompoundEnv,
  args: {
    id: string;
    transactionId: string;
    uploaderId: string;
    r2Key: string;
    filename: string;
    contentType: AttachmentContentType;
    sizeBytes: number;
    /** Receipt-intelligence seed (0138): "pending" for images (the upload
     *  route fires the vision pass via waitUntil), "unsupported" for PDFs. */
    extractionStatus: string | null;
  },
): Promise<void> {
  await env.DB_CORE
    .prepare(
      `INSERT INTO transaction_attachments
         (id, transaction_id, user_id, r2_key, filename, content_type, size_bytes, extraction_status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(args.id, args.transactionId, args.uploaderId, args.r2Key, args.filename, args.contentType, args.sizeBytes, args.extractionStatus)
    .run();
}

/** Delete one attachment: R2 object first, then the row. */
export async function deleteAttachment(env: CompoundEnv, row: { id: string; r2_key: string }): Promise<void> {
  await requirePrivateR2(env as R2SplitEnv).delete(row.r2_key);
  await env.DB_CORE
    .prepare(`DELETE FROM transaction_attachments WHERE id = ?`)
    .bind(row.id)
    .run();
}

/** Stream body for the read route. Private bucket with legacy fallback. */
export async function getAttachmentBody(env: CompoundEnv, r2Key: string) {
  return r2GetPrivate(env as R2SplitEnv, r2Key);
}

/**
 * Purge every attachment on a transaction — the manual-DELETE cascade
 * (a deleted manual row must not strand receipt bytes). Best-effort per
 * object; a failed R2 delete logs and still removes the row so the UI never
 * shows a ghost attachment (the deletion sweep catches stragglers at
 * account erasure).
 */
export async function purgeAttachmentsForTransaction(env: CompoundEnv, transactionId: string): Promise<void> {
  const { results } = await env.DB_CORE
    .prepare(`SELECT id, r2_key FROM transaction_attachments WHERE transaction_id = ?`)
    .bind(transactionId)
    .all<{ id: string; r2_key: string }>();
  if (!results?.length) return;
  const bucket = requirePrivateR2(env as R2SplitEnv);
  for (const r of results) {
    await bucket.delete(r.r2_key).catch((err) => log.warn("purge_r2_delete_failed", { key: r.r2_key, err }));
  }
  await env.DB_CORE
    .prepare(`DELETE FROM transaction_attachments WHERE transaction_id = ?`)
    .bind(transactionId)
    .run();
}
