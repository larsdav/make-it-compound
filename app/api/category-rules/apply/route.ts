/**
 * POST /api/category-rules/apply — mobile parity for the
 * `applyCategorizationRules` Server Action. Runs the SHARED engine
 * (lib/categories/apply-rules) over the caller's uncategorized transactions
 * so mobile and web — and Plaid sync — categorize identically.
 *
 * Returns `{ applied: number }`.
 */

import { NextResponse } from "next/server";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { applyCategorizationRulesForUser } from "@/lib/categories/apply-rules";
import { unauthorized, serverError } from "@/lib/api-error";
import { logger } from "@/lib/log";

const log = logger.child({ module: "api.category-rules.apply" });

export async function POST() {
  const user = await getApiUser();
  if (!user) return unauthorized();

  const env = await getEnvAsync();
  try {
    const { applied } = await applyCategorizationRulesForUser(user.id, env);
    return NextResponse.json({ applied });
  } catch (err) {
    log.error("apply_failed", { userId: user.id, err });
    return serverError();
  }
}
