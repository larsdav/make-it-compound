/**
 * PATCH  /api/hsa/reimbursables/[reimbursableId] — edit a claim (amount /
 *        service date / provider / notes) or flip its reimbursement status.
 * DELETE /api/hsa/reimbursables/[reimbursableId] — remove a mistaken tag
 *        (the transaction + receipt are untouched).
 *
 * Household members can edit each other's claims (the vault is a shared
 * household resource, goals rule); out-of-scope rows 404 without existence
 * leak. Plus-gated like the rest of the vault. REST-only (receipts rule).
 * Contract: specs/financial-planning.md §HSA vault.
 */

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { apiError, unauthorized, badRequest, notFound, serverError } from "@/lib/api-error";
import { logger } from "@/lib/log";
import { auditAction } from "@/lib/audit";
import { track } from "@/lib/analytics/track";
import { hsaReimbursablePatchSchema } from "@/schemas/domain/hsa";
import {
  dbUpdateHsaReimbursable,
  dbSetHsaReimbursableStatus,
  dbDeleteHsaReimbursable,
} from "@/lib/mutations";
import { getHsaReimbursableForCaller } from "@/lib/hsa/vault";
import { isPlusTier, PLUS_REQUIRED_CODE } from "@/lib/billing/tier";

const log = logger.child({ module: "api.hsa.reimbursable" });
const idSchema = z.string().uuid();

type Params = { params: Promise<{ reimbursableId: string }> };

export async function PATCH(req: NextRequest, { params }: Params) {
  const user = await getApiUser();
  if (!user) return unauthorized();

  const { reimbursableId } = await params;
  if (!idSchema.safeParse(reimbursableId).success) return badRequest("Invalid id");

  const parsed = hsaReimbursablePatchSchema.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) return badRequest("Invalid request", parsed.error.issues);
  const patch = parsed.data;

  const env = await getEnvAsync();
  if (!(await isPlusTier(user.id, env))) {
    return apiError(402, "The HSA vault is a Compound Plus feature.", { code: PLUS_REQUIRED_CODE });
  }

  const row = await getHsaReimbursableForCaller(user.id, env, reimbursableId);
  if (!row) return notFound("Not found");

  try {
    const { status, ...fields } = patch;
    if (Object.keys(fields).length > 0) {
      await dbUpdateHsaReimbursable(env.DB_CORE, row.id, fields);
    }
    if (status !== undefined && status !== row.status) {
      await dbSetHsaReimbursableStatus(env.DB_CORE, row.id, status);
      if (status === "reimbursed") {
        track(env, "hsa_expense_reimbursed", { userId: user.id, value: row.amount_cents });
      }
    }

    void auditAction({
      userId:       user.id,
      action:       "hsa.reimbursable_updated",
      resourceType: "hsa_reimbursable",
      resourceId:   row.id,
      success:      true,
      metadata:     { status: status ?? row.status },
    });
    return NextResponse.json({ ok: true });
  } catch (err) {
    log.error("hsa_reimbursable_patch_failed", { reimbursableId, err });
    return serverError();
  }
}

export async function DELETE(_req: NextRequest, { params }: Params) {
  const user = await getApiUser();
  if (!user) return unauthorized();

  const { reimbursableId } = await params;
  if (!idSchema.safeParse(reimbursableId).success) return badRequest("Invalid id");

  const env = await getEnvAsync();
  if (!(await isPlusTier(user.id, env))) {
    return apiError(402, "The HSA vault is a Compound Plus feature.", { code: PLUS_REQUIRED_CODE });
  }

  const row = await getHsaReimbursableForCaller(user.id, env, reimbursableId);
  if (!row) return notFound("Not found");

  try {
    await dbDeleteHsaReimbursable(env.DB_CORE, row.id);
    void auditAction({
      userId:       user.id,
      action:       "hsa.reimbursable_deleted",
      resourceType: "hsa_reimbursable",
      resourceId:   row.id,
      success:      true,
      metadata:     { amountCents: row.amount_cents },
    });
    track(env, "hsa_expense_deleted", { userId: user.id });
    return NextResponse.json({ ok: true });
  } catch (err) {
    log.error("hsa_reimbursable_delete_failed", { reimbursableId, err });
    return serverError();
  }
}
