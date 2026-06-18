/**
 * GET  /api/settings/merchant-automap — list the budget owner's merchant
 * auto-categorization overrides (hardcoded everything-store defaults + the
 * user's custom abstain/auto rows), each with its effective state.
 *
 * POST /api/settings/merchant-automap — set one merchant's preference.
 * Body: { merchant: string, abstain: boolean }. `abstain=true` means "never
 * auto-categorize this merchant" (always manual review); `false` re-enables
 * auto-mapping. A preference equal to the hardcoded default removes the
 * override row (revert to default).
 *
 * Owner-scoped (Gap 2): a household partner reads/writes the owner's shared
 * list, exactly like mapping assignments.
 *
 * Mirror of the budget-settings Server Action; both call the shared helpers in
 * lib/budget-methods/merchant-automap.
 */

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { unauthorized, badRequest, serverError } from "@/lib/api-error";
import { auditAction } from "@/lib/audit";
import { logger } from "@/lib/log";
import { openWriteSession, flushBookmark } from "@/lib/db/server-session";
import { getBudgetOwnerId } from "@/lib/budget-methods/household";
import {
  listMerchantAutomapEntries,
  setMerchantAutomapOverride,
} from "@/lib/budget-methods/merchant-automap";
import type { MerchantAutomapResponse } from "@/schemas/api/responses";

const log = logger.child({ module: "api.settings.merchant-automap" });

export async function GET() {
  const user = await getApiUser();
  if (!user) return unauthorized();

  const env = await getEnvAsync();
  try {
    const ownerId = await getBudgetOwnerId(env, user.id);
    const merchants = await listMerchantAutomapEntries(env.DB_CORE, ownerId);
    return NextResponse.json({ merchants } satisfies MerchantAutomapResponse);
  } catch (err) {
    log.error("list_failed", { userId: user.id, err });
    return serverError();
  }
}

const bodySchema = z.object({
  merchant: z.string().min(1).max(200),
  abstain:  z.boolean(),
});

export async function POST(req: NextRequest) {
  const user = await getApiUser();
  if (!user) return unauthorized();

  let raw: unknown;
  try { raw = await req.json(); } catch { return badRequest("Invalid JSON"); }
  const parsed = bodySchema.safeParse(raw);
  if (!parsed.success) return badRequest("Invalid body", parsed.error.flatten());

  const env = await getEnvAsync();
  const ownerId = await getBudgetOwnerId(env, user.id);
  const core = openWriteSession(env.DB_CORE);
  try {
    const { merchantNormalized } = await setMerchantAutomapOverride(
      core, ownerId, parsed.data.merchant, parsed.data.abstain,
    );
    void auditAction({
      userId:       user.id,
      action:       "merchant_automap.override.set",
      resourceType: "merchant_automap_override",
      resourceId:   merchantNormalized,
      success:      true,
      metadata:     { abstain: parsed.data.abstain },
    });
    const merchants = await listMerchantAutomapEntries(core, ownerId);
    await flushBookmark(core);
    return NextResponse.json({ merchants } satisfies MerchantAutomapResponse);
  } catch (err) {
    log.error("set_failed", { userId: user.id, err });
    return serverError();
  }
}
