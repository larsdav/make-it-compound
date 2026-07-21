/**
 * GET /api/hsa/vault — the HSA shoebox in one shot: unreimbursed headline,
 * lifetime reimbursed, the household's tagged HSA accounts, and the claim
 * list. REST-only (no Server-Action twin, the receipts rule) — web and
 * mobile both call this. Household-scoped reads.
 *
 * Plus-gated HARD (402 `plus_required`) — the vault is a Compound Plus
 * feature end to end (unlike receipt capture there is no free capture leg;
 * the tax-export precedent). Contract: specs/financial-planning.md §HSA vault.
 */

import { z } from "zod";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { apiError, unauthorized, serverError } from "@/lib/api-error";
import { jsonPrivate } from "@/lib/http-cache";
import { logger } from "@/lib/log";
import { getHsaVaultSummary, listHsaReimbursables } from "@/lib/hsa/vault";
import { isPlusTier, PLUS_REQUIRED_CODE } from "@/lib/billing/tier";
import type { HsaVaultResponse } from "@/schemas/api/responses";
import type { NextRequest } from "next/server";

const log = logger.child({ module: "api.hsa.vault" });

const statusSchema = z.enum(["unreimbursed", "reimbursed"]);

export async function GET(req: NextRequest) {
  const user = await getApiUser();
  if (!user) return unauthorized();

  const env = await getEnvAsync();
  if (!(await isPlusTier(user.id, env))) {
    return apiError(402, "The HSA vault is a Compound Plus feature.", { code: PLUS_REQUIRED_CODE });
  }

  const statusParam = req.nextUrl.searchParams.get("status");
  const status = statusSchema.safeParse(statusParam).success
    ? (statusParam as "unreimbursed" | "reimbursed")
    : undefined;

  try {
    const [summary, reimbursables] = await Promise.all([
      getHsaVaultSummary(user.id, env),
      listHsaReimbursables(user.id, env, { status, limit: 200 }),
    ]);

    const body: HsaVaultResponse = {
      unreimbursedCents: summary.unreimbursedCents,
      unreimbursedCount: summary.unreimbursedCount,
      reimbursedCents:   summary.reimbursedCents,
      hsaAccounts:       summary.hsaAccounts,
      reimbursables: reimbursables.map((r) => ({
        id:            r.id,
        transactionId: r.transaction_id,
        attachmentId:  r.attachment_id,
        amountCents:   r.amount_cents,
        serviceDate:   r.service_date,
        provider:      r.provider,
        status:        r.status,
        reimbursedAt:  r.reimbursed_at,
        notes:         r.notes,
        createdAt:     r.created_at,
      })),
    };
    return jsonPrivate(body);
  } catch (err) {
    log.error("hsa_vault_read_failed", { userId: user.id, err });
    return serverError();
  }
}
