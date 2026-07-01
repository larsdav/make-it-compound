/**
 * GET /api/invoices — the signed-in CLIENT's own invoices (their read
 * projection: coach-issued bills, newest first). Folds into the mobile/web
 * settings-subscription screen (v1 has no dedicated invoices nav item).
 *
 * Read-only: the client never writes invoice state (single-writer discipline —
 * the coach action does). Any signed-in user; returns an empty list when they
 * have no invoices.
 */

import { NextResponse } from "next/server";
import { getApiUser } from "@/lib/auth/api-user";
import { unauthorized, serverError } from "@/lib/api-error";
import { dbListClientInvoices } from "@/lib/mutations/coach-payments";
import { logger } from "@/lib/log";
import type { CoachInvoicesResponse } from "@/schemas/api/responses";

const log = logger.child({ module: "api.invoices" });

export async function GET() {
  const user = await getApiUser();
  if (!user) return unauthorized();
  try {
    const invoices = await dbListClientInvoices(user.id);
    return NextResponse.json({ invoices } satisfies CoachInvoicesResponse);
  } catch (err) {
    log.error("list_client_invoices_failed", { userId: user.id, err });
    return serverError();
  }
}
