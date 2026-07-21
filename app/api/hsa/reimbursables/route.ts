/**
 * POST /api/hsa/reimbursables — tag an expense as HSA-reimbursable.
 *
 * Two shapes (schemas/domain/hsa.ts):
 *   • transactionId set → the claim rides a settled household EXPENSE
 *     (amount defaults to the txn amount, overridable DOWN to the eligible
 *     portion — a pharmacy run can be half groceries; never above it).
 *     serviceDate/provider default from the transaction.
 *   • no transactionId → manual/cash entry (serviceDate required).
 *
 * Stable codes (mobile contract, never rename): `plus_required` (402),
 * `already_tagged` (409), `bad_transaction`, `bad_amount`, `bad_attachment`.
 * REST-only (receipts rule). Contract: specs/financial-planning.md §HSA vault.
 */

import { NextResponse, type NextRequest } from "next/server";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { apiError, unauthorized, badRequest, serverError } from "@/lib/api-error";
import { logger } from "@/lib/log";
import { auditAction } from "@/lib/audit";
import { track } from "@/lib/analytics/track";
import { getHouseholdKey } from "@/lib/household";
import { hsaReimbursableCreateSchema } from "@/schemas/domain/hsa";
import { dbCreateHsaReimbursable } from "@/lib/mutations";
import {
  findHsaReimbursableByTransaction,
  getTaggableTransaction,
} from "@/lib/hsa/vault";
import { getAttachmentRow } from "@/lib/transactions/attachments";
import { isPlusTier, PLUS_REQUIRED_CODE } from "@/lib/billing/tier";

const log = logger.child({ module: "api.hsa.reimbursables" });

export async function POST(req: NextRequest) {
  const user = await getApiUser();
  if (!user) return unauthorized();

  const parsed = hsaReimbursableCreateSchema.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) return badRequest("Invalid request", parsed.error.issues);
  const input = parsed.data;

  const env = await getEnvAsync();
  if (!(await isPlusTier(user.id, env))) {
    return apiError(402, "The HSA vault is a Compound Plus feature.", { code: PLUS_REQUIRED_CODE });
  }

  try {
    let serviceDate = input.serviceDate ?? null;
    let provider    = input.provider ?? null;
    const amountCents = input.amountCents;

    if (input.transactionId) {
      const txn = await getTaggableTransaction(user.id, env, input.transactionId);
      if (!txn) {
        return apiError(400, "That transaction can't hold an HSA claim.", { code: "bad_transaction" });
      }
      // Eligible portion can never exceed what actually left the account.
      if (amountCents > txn.amount_cents) {
        return apiError(400, "The eligible amount can't exceed the transaction amount.", { code: "bad_amount" });
      }
      const existing = await findHsaReimbursableByTransaction(user.id, env, input.transactionId);
      if (existing) {
        return apiError(409, "This transaction is already in the HSA vault.", { code: "already_tagged" });
      }
      serviceDate ??= txn.date;
      provider    ??= txn.display_name;
    }

    if (input.attachmentId) {
      const att = await getAttachmentRow(env, input.attachmentId);
      const attachedToTxn =
        att != null &&
        input.transactionId != null &&
        att.transaction_id === input.transactionId;
      if (!attachedToTxn) {
        // Evidence must be a receipt on the SAME transaction (household scope
        // is implied: the txn already passed the household check above).
        return apiError(400, "Attachment doesn't belong to this transaction.", { code: "bad_attachment" });
      }
    }

    const { householdId } = await getHouseholdKey(user.id, env);
    const id = await dbCreateHsaReimbursable(env.DB_CORE, user.id, householdId, {
      transactionId: input.transactionId ?? null,
      attachmentId:  input.attachmentId ?? null,
      amountCents,
      serviceDate:   serviceDate as string, // schema refine guarantees it for manual entries
      provider,
      notes: input.notes ?? null,
    });

    await auditAction({
      userId:       user.id,
      action:       "hsa.reimbursable_created",
      resourceType: "hsa_reimbursable",
      resourceId:   id,
      metadata:     { transactionId: input.transactionId ?? null, amountCents },
    });
    track(env, "hsa_expense_tagged", {
      userId: user.id,
      value:  amountCents,
      metadata: { source: input.transactionId == null ? "manual" : "transaction" },
    });

    return NextResponse.json({ id }, { status: 201 });
  } catch (err) {
    log.error("hsa_reimbursable_create_failed", { userId: user.id, err });
    return serverError();
  }
}
