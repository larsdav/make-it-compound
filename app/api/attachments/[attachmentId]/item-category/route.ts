/**
 * PATCH /api/attachments/[attachmentId]/item-category — correct one receipt
 * line item's category tag (2026-07-16).
 *
 * The extraction's per-item chips are the model's guesses; this is the
 * user's override. Writes the chosen category's NAME back into the stored
 * extraction JSON (the same representation the model emits — read-time
 * resolution stays one code path) and returns the refreshed wire attachment,
 * so the suggestion bundle (suggestedCategory / suggestedSplit) recomputes
 * live from the corrected tags. `categoryId: null` clears the tag.
 *
 * NOT Plus-gated: no model call, no cost — a downgraded user may still tidy
 * an extraction they already have. Same household scope + no-leak 404 rules
 * as the sibling routes. Serves web AND mobile (getApiUser covers both).
 */

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { ledgerForUser } from "@/lib/db/ledger";
import { getHouseholdReadScope } from "@/lib/household";
import { getAttachmentRow, listAttachments } from "@/lib/transactions/attachments";
import {
  parseStoredExtraction,
  setStoredItemCategory,
  buildAttachmentWire,
} from "@/lib/transactions/receipt-extract";
import { getCategoriesForScope, pickerCategories } from "@/lib/categories-cache";
import { apiError, unauthorized, badRequest, notFound } from "@/lib/api-error";

const idSchema = z.string().uuid();
const bodySchema = z.object({
  /** Stored-extraction index (the wire `items[].index` field). */
  index: z.number().int().min(0).max(39),
  /** Active category to tag the item with, or null to clear the tag. */
  categoryId: z.string().uuid().nullable(),
});

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ attachmentId: string }> },
) {
  const user = await getApiUser();
  if (!user) return unauthorized();

  const { attachmentId } = await params;
  if (!idSchema.safeParse(attachmentId).success) return badRequest("Invalid id");

  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return badRequest("Invalid request body");
  const { index, categoryId } = parsed.data;

  const env = await getEnvAsync();
  const row = await getAttachmentRow(env, attachmentId);
  if (!row) return notFound("Attachment not found");

  const scope = await getHouseholdReadScope(user.id, env);
  if (!scope.userIds.includes(row.user_id)) return notFound("Attachment not found");

  const stored =
    row.extraction_status === "done" ? parseStoredExtraction(row.extraction_json) : null;
  if (!stored) {
    return apiError(409, "This receipt hasn't been read yet.", { code: "no_extraction" });
  }

  // Only categories the household actually offers (active, picker-visible) —
  // the same list the model chooses from.
  const active = pickerCategories(await getCategoriesForScope(scope.userIds, env));
  const category = categoryId ? active.find((c) => c.id === categoryId) ?? null : null;
  if (categoryId && !category) {
    return apiError(400, "That category isn't available.", { code: "bad_category" });
  }

  const updated = setStoredItemCategory(stored, index, category?.name ?? null);
  if (!updated) return apiError(400, "That receipt item doesn't exist.", { code: "bad_item_index" });

  await env.DB_CORE
    .prepare(`UPDATE transaction_attachments SET extraction_json = ? WHERE id = ?`)
    .bind(JSON.stringify(updated), attachmentId)
    .run();

  // Rebuild the wire attachment so the client gets the recomputed suggestion
  // bundle in the same response (mirrors the extract route's shape).
  const txn = await ledgerForUser(user.id, env)
    .prepare(`SELECT amount_cents, category_id FROM transactions WHERE id = ? LIMIT 1`)
    .bind(row.transaction_id)
    .first<{ amount_cents: number; category_id: string | null }>();
  if (!txn) return notFound("Attachment not found");
  const splitCount = await env.DB_CORE
    .prepare(`SELECT COUNT(*) AS cnt FROM transaction_splits WHERE transaction_id = ?`)
    .bind(row.transaction_id)
    .first<{ cnt: number }>();

  const metas = await listAttachments(env, row.transaction_id);
  const meta = metas.find((m) => m.id === attachmentId);
  if (!meta) return notFound("Attachment not found");
  const wire = buildAttachmentWire(
    meta,
    {
      amountCents: txn.amount_cents,
      categoryId: txn.category_id,
      hasSplits: (splitCount?.cnt ?? 0) > 0,
    },
    active,
  );
  return NextResponse.json({ ok: true, attachment: wire });
}
