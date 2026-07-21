/**
 * Shared SQL helpers for HSA-vault mutations (hsa_reimbursables, migration
 * 0144). Single writer for both the web Server Actions and the REST mirror —
 * no duplicated SQL. Audit, revalidatePath, and analytics stay in the caller.
 *
 * Contract: specs/financial-planning.md §HSA vault. amount_cents is the
 * ELIGIBLE portion (can be less than the transaction amount, never ≤ 0);
 * one reimbursable per transaction (partial unique index — callers pre-check
 * and surface 409 `already_tagged`).
 */

import type { D1Queryable } from "@/lib/db/server-session";

export interface HsaReimbursableRow {
  id:             string;
  user_id:        string;
  household_id:   string | null;
  transaction_id: string | null;
  attachment_id:  string | null;
  amount_cents:   number;
  service_date:   string;
  provider:       string | null;
  status:         "unreimbursed" | "reimbursed";
  reimbursed_at:  string | null;
  notes:          string | null;
  created_at:     string;
  updated_at:     string;
}

export async function dbCreateHsaReimbursable(
  db: D1Queryable,
  userId: string,
  householdId: string | null,
  data: {
    transactionId?: string | null;
    attachmentId?:  string | null;
    amountCents:    number;
    serviceDate:    string;          // YYYY-MM-DD
    provider?:      string | null;
    notes?:         string | null;
  },
): Promise<string> {
  const id = crypto.randomUUID();
  await db
    .prepare(
      `INSERT INTO hsa_reimbursables
         (id, user_id, household_id, transaction_id, attachment_id,
          amount_cents, service_date, provider, notes)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      id, userId, householdId,
      data.transactionId ?? null, data.attachmentId ?? null,
      data.amountCents, data.serviceDate,
      data.provider ?? null, data.notes ?? null,
    )
    .run();
  return id;
}

export async function dbUpdateHsaReimbursable(
  db: D1Queryable,
  id: string,
  patch: {
    amountCents?: number;
    serviceDate?: string;
    provider?:    string | null;
    notes?:       string | null;
  },
): Promise<void> {
  const sets:  string[] = [];
  const binds: (string | number | null)[] = [];
  if (patch.amountCents !== undefined) { sets.push("amount_cents = ?");  binds.push(patch.amountCents); }
  if (patch.serviceDate !== undefined) { sets.push("service_date = ?");  binds.push(patch.serviceDate); }
  if (patch.provider    !== undefined) { sets.push("provider = ?");      binds.push(patch.provider); }
  if (patch.notes       !== undefined) { sets.push("notes = ?");         binds.push(patch.notes); }
  if (!sets.length) return;
  sets.push("updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')");
  await db
    .prepare(`UPDATE hsa_reimbursables SET ${sets.join(", ")} WHERE id = ?`)
    .bind(...binds, id)
    .run();
}

/** Flip reimbursement status. Marking reimbursed stamps reimbursed_at "now";
 *  un-marking (back to unreimbursed) clears it. */
export async function dbSetHsaReimbursableStatus(
  db: D1Queryable,
  id: string,
  status: "unreimbursed" | "reimbursed",
): Promise<void> {
  await db
    .prepare(
      `UPDATE hsa_reimbursables SET
         status        = ?,
         reimbursed_at = CASE WHEN ? = 'reimbursed'
                              THEN strftime('%Y-%m-%dT%H:%M:%fZ','now')
                              ELSE NULL END,
         updated_at    = strftime('%Y-%m-%dT%H:%M:%fZ','now')
       WHERE id = ?`,
    )
    .bind(status, status, id)
    .run();
}

/** Hard delete (a mistaken tag). The transaction + receipt are untouched. */
export async function dbDeleteHsaReimbursable(db: D1Queryable, id: string): Promise<void> {
  await db.prepare(`DELETE FROM hsa_reimbursables WHERE id = ?`).bind(id).run();
}
