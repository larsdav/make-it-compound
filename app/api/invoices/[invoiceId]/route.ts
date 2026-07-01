/**
 * GET /api/invoices/[invoiceId] — a single invoice, CLIENT-scoped (their read
 * projection). Returns 404 when the invoice isn't the caller's, so the id
 * space never leaks another client's bill. Read-only.
 */

import { NextResponse } from "next/server";
import { getApiUser } from "@/lib/auth/api-user";
import { unauthorized, notFound, serverError } from "@/lib/api-error";
import { dbGetClientInvoice } from "@/lib/mutations/coach-payments";
import { logger } from "@/lib/log";
import type { CoachInvoiceResponse } from "@/schemas/api/responses";

const log = logger.child({ module: "api.invoices.detail" });

export async function GET(
  _req: Request,
  ctx: { params: Promise<{ invoiceId: string }> },
) {
  const user = await getApiUser();
  if (!user) return unauthorized();
  const { invoiceId } = await ctx.params;

  try {
    const invoice = await dbGetClientInvoice(user.id, invoiceId);
    if (!invoice) return notFound("We couldn't find that invoice.");
    return NextResponse.json(invoice satisfies CoachInvoiceResponse);
  } catch (err) {
    log.error("get_client_invoice_failed", { userId: user.id, invoiceId, err });
    return serverError();
  }
}
