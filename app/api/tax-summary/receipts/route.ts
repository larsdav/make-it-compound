/**
 * GET /api/tax-summary/receipts?year=YYYY — one ZIP of every receipt
 * attached to the year's TAX-LINE transactions (2026-07-15). The document
 * companion to the CPA CSV: the CSV says what was spent, this carries the
 * proof.
 *
 * Compound Plus gate: same as the CSV export (the in-app tax summary stays
 * free; tax-PREP artifacts are Plus). Store-only ZIP (lib/zip.ts) — the
 * webp/pdf members are already compressed. Entries are named
 * `<date>_<merchant>_<dollars>_<n>.<ext>` so a CPA can eyeball the folder.
 * Bounded: ≤200 files / ≤80 MB (`tax_receipts_too_large` past that — cap is
 * far above any plausible personal tax year).
 */

import { NextResponse, type NextRequest } from "next/server";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { ledgerForUser } from "@/lib/db/ledger";
import { getHouseholdReadScope, householdScopeSql } from "@/lib/household";
import { isPlusTier, PLUS_REQUIRED_CODE } from "@/lib/billing/tier";
import { getAttachmentBody } from "@/lib/transactions/attachments";
import { buildZip, type ZipEntry } from "@/lib/zip";
import { auditAction } from "@/lib/audit";
import { apiError, unauthorized } from "@/lib/api-error";
import { logger } from "@/lib/log";

const log = logger.child({ module: "api.tax-summary.receipts" });

const MAX_FILES = 200;
const MAX_TOTAL_BYTES = 80 * 1024 * 1024;

function zipSafe(s: string): string {
  return s.replace(/[^a-zA-Z0-9._ -]/g, "").replace(/\s+/g, "-").slice(0, 60) || "receipt";
}

export async function GET(req: NextRequest) {
  const user = await getApiUser();
  if (!user) return unauthorized();

  const yearStr = new URL(req.url).searchParams.get("year");
  const year = yearStr ? parseInt(yearStr, 10) : NaN;
  if (!Number.isFinite(year) || year < 2000 || year > 2100) {
    return apiError(400, "Invalid year");
  }

  const env = await getEnvAsync();
  if (!(await isPlusTier(user.id, env))) {
    return apiError(402, "Tax-prep export is a Compound Plus feature.", { code: PLUS_REQUIRED_CODE });
  }

  const scope = await getHouseholdReadScope(user.id, env);
  const sc = householdScopeSql(scope, "user_id");

  // Tax-line transactions for the year (same universe as the CSV export).
  const cats = await env.DB_CORE
    .prepare(
      `SELECT id FROM categories
       WHERE ${sc.whereClause} AND tax_line IS NOT NULL AND is_archived = 0`,
    )
    .bind(...sc.binds)
    .all<{ id: string }>();
  const catIds = (cats.results ?? []).map((c) => c.id);
  if (catIds.length === 0) {
    return apiError(404, "No tax-relevant categories are set up for this year.", { code: "no_tax_receipts" });
  }

  const catPh = catIds.slice(0, 60).map(() => "?").join(",");
  const txns = await ledgerForUser(user.id, env)
    .prepare(
      `SELECT id, date, merchant_name, name, amount_cents FROM transactions
       WHERE ${sc.whereClause} AND date >= ? AND date <= ? AND amount_cents > 0
         AND category_id IN (${catPh})
       ORDER BY date ASC LIMIT 2000`,
    )
    .bind(...sc.binds, `${year}-01-01`, `${year}-12-31`, ...catIds.slice(0, 60))
    .all<{ id: string; date: string; merchant_name: string | null; name: string; amount_cents: number }>();
  const txnById = new Map((txns.results ?? []).map((t) => [t.id, t]));
  if (txnById.size === 0) {
    return apiError(404, "No tax-relevant transactions found for this year.", { code: "no_tax_receipts" });
  }

  // Their attachments (chunked IN query).
  const ids = [...txnById.keys()];
  const attachRows: { id: string; transaction_id: string; r2_key: string; content_type: string; size_bytes: number }[] = [];
  for (let i = 0; i < ids.length; i += 80) {
    const chunk = ids.slice(i, i + 80);
    const ph = chunk.map(() => "?").join(",");
    const { results } = await env.DB_CORE
      .prepare(
        `SELECT id, transaction_id, r2_key, content_type, size_bytes
         FROM transaction_attachments WHERE transaction_id IN (${ph})`,
      )
      .bind(...chunk)
      .all<{ id: string; transaction_id: string; r2_key: string; content_type: string; size_bytes: number }>();
    attachRows.push(...(results ?? []));
  }
  if (attachRows.length === 0) {
    return apiError(404, "No receipts are attached to this year's tax-relevant transactions.", { code: "no_tax_receipts" });
  }
  if (attachRows.length > MAX_FILES || attachRows.reduce((s, a) => s + a.size_bytes, 0) > MAX_TOTAL_BYTES) {
    return apiError(413, "Too many receipts to bundle in one download.", { code: "tax_receipts_too_large" });
  }

  // Fetch bytes and assemble the archive.
  const entries: ZipEntry[] = [];
  const perTxnIndex = new Map<string, number>();
  for (const a of attachRows) {
    const t = txnById.get(a.transaction_id);
    if (!t) continue;
    const body = await getAttachmentBody(env, a.r2_key);
    if (!body) {
      log.warn("tax_zip_object_missing", { attachmentId: a.id });
      continue;
    }
    const n = (perTxnIndex.get(a.transaction_id) ?? 0) + 1;
    perTxnIndex.set(a.transaction_id, n);
    const ext = a.content_type === "application/pdf" ? "pdf" : "webp";
    const merchant = zipSafe(t.merchant_name || t.name);
    const dollars = (t.amount_cents / 100).toFixed(2);
    entries.push({
      name: `${t.date}_${merchant}_$${dollars}${n > 1 ? `_${n}` : ""}.${ext}`,
      bytes: new Uint8Array(await body.arrayBuffer()),
    });
  }
  if (entries.length === 0) {
    return apiError(404, "No receipts are attached to this year's tax-relevant transactions.", { code: "no_tax_receipts" });
  }

  const zip = buildZip(entries, new Date());

  void auditAction({
    userId: user.id,
    action: "data_export.completed",
    resourceType: "tax_receipts",
    resourceId: String(year),
    success: true,
    metadata: { files: entries.length },
  });

  return new NextResponse(zip as unknown as BodyInit, {
    headers: {
      "Content-Type": "application/zip",
      "Content-Disposition": `attachment; filename="compound-tax-receipts-${year}.zip"`,
      "Cache-Control": "private, no-store",
    },
  });
}
