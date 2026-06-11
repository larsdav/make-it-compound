/**
 * POST /api/account/export — queue a full data export (mobile mirror of
 * `requestExport` in app/(app)/app/settings/data-export-actions.ts; both
 * call lib/lifecycle/data-export.requestDataExport).
 *
 * Step-up gated: exports egress every transaction the user has. Bearer
 * clients satisfy the gate with the `x-mic-step-up` header minted by
 * POST /api/auth/step-up. Stable error code: step_up_required.
 *
 * Body: { format: "json" | "csv" }. The export generates in the background
 * worker; the download lands at GET /api/account/export/[id]/download (and
 * the user gets an email).
 */

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getApiUser } from "@/lib/auth/api-user";
import { requestDataExport } from "@/lib/lifecycle/data-export";
import { requireRecentMfa } from "@/lib/mfa/step-up";
import { unauthorized, badRequest, apiError, serverError } from "@/lib/api-error";
import { logger } from "@/lib/log";

const log = logger.child({ module: "api.account.export" });

const bodySchema = z.object({ format: z.enum(["json", "csv"]) });

export async function POST(req: NextRequest) {
  const user = await getApiUser();
  if (!user) return unauthorized();
  if (!user.email) return badRequest("Your account has no email on file.");

  let body: unknown;
  try { body = await req.json(); } catch { return badRequest("Invalid JSON"); }
  const parsed = bodySchema.safeParse(body);
  if (!parsed.success) return badRequest("Invalid body", parsed.error.flatten());

  const stepUp = await requireRecentMfa({
    returnTo: "/app/settings/data",
    userId: user.id,
  });
  if (!stepUp.ok) {
    return apiError(401, "Confirm with your authenticator app to continue.", {
      code: "step_up_required",
      extra: { stepUpUrl: stepUp.redirectTo },
    });
  }

  try {
    const result = await requestDataExport(user.id, user.email, parsed.data.format);
    if (!result.ok) return apiError(400, result.error);
    return NextResponse.json({ ok: true, exportId: result.exportId });
  } catch (err) {
    log.error("export_failed", { userId: user.id, err });
    return serverError();
  }
}
