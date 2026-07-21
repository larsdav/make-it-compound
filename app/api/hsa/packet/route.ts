/**
 * GET /api/hsa/packet — the HSA reimbursement evidence packet as a PDF:
 * headline totals + the full claim ledger (both statuses), receipt-backed
 * flags included. Rendered via Browser Rendering (lib/pdf/render.ts), the
 * transactions-export pattern. Receipt IMAGES stay in the app behind
 * GET /api/attachments/[id] — the packet records which claims are backed,
 * it does not embed the files.
 *
 * Plus-gated (402 `plus_required`), household-scoped, audited.
 * Contract: specs/financial-planning.md §HSA vault.
 */

import { NextResponse } from "next/server";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { apiError, unauthorized, serverError } from "@/lib/api-error";
import { logger } from "@/lib/log";
import { auditAction } from "@/lib/audit";
import { track } from "@/lib/analytics/track";
import { getHsaVaultSummary, listHsaReimbursables } from "@/lib/hsa/vault";
import { renderHtmlToPdf } from "@/lib/pdf/render";
import { renderHsaPacketHtml } from "@/lib/pdf/templates";
import { isPlusTier, PLUS_REQUIRED_CODE } from "@/lib/billing/tier";

const log = logger.child({ module: "api.hsa.packet" });

export async function GET() {
  const user = await getApiUser();
  if (!user) return unauthorized();

  const env = await getEnvAsync();
  if (!(await isPlusTier(user.id, env))) {
    return apiError(402, "The HSA vault is a Compound Plus feature.", { code: PLUS_REQUIRED_CODE });
  }

  try {
    const [summary, claims] = await Promise.all([
      getHsaVaultSummary(user.id, env),
      listHsaReimbursables(user.id, env, { limit: 200 }),
    ]);

    const html = renderHsaPacketHtml({
      generatedDate: new Date().toLocaleDateString("en-US", {
        month: "short", day: "numeric", year: "numeric",
      }),
      unreimbursedCents: summary.unreimbursedCents,
      unreimbursedCount: summary.unreimbursedCount,
      reimbursedCents:   summary.reimbursedCents,
      claims: claims.map((c) => ({
        serviceDate: c.service_date,
        provider:    c.provider ?? "—",
        amountCents: c.amount_cents,
        status: c.status === "reimbursed"
          ? `Reimbursed ${c.reimbursed_at?.slice(0, 10) ?? ""}`.trim()
          : "Unreimbursed",
        hasReceipt: c.attachment_id != null,
        notes:      c.notes ?? "",
      })),
    });

    const pdf = await renderHtmlToPdf(env, html, { format: "A4" });

    void auditAction({
      userId:       user.id,
      action:       "hsa.packet_exported",
      resourceType: "hsa_reimbursable",
      success:      true,
      metadata:     { claimCount: claims.length },
    });
    track(env, "hsa_packet_exported", { userId: user.id, value: claims.length });

    const today = new Date().toISOString().slice(0, 10);
    return new NextResponse(pdf as unknown as BodyInit, {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `attachment; filename="hsa-reimbursement-packet-${today}.pdf"`,
      },
    });
  } catch (err) {
    log.error("hsa_packet_failed", { userId: user.id, err });
    return serverError();
  }
}
