/**
 * POST /api/pay-yourself-first/upgrade-prompt/dismiss — permanently dismiss
 * the 60-day PYF upgrade prompt (shown once; never re-shown after dismissal
 * — KV `pyf_upgrade_prompt_dismissed:<userId>`, no TTL).
 */

import { NextResponse } from "next/server";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { unauthorized, serverError } from "@/lib/api-error";
import { logger } from "@/lib/log";

const log = logger.child({ module: "api.pay-yourself-first.upgrade-prompt.dismiss" });

export async function POST() {
  const user = await getApiUser();
  if (!user) return unauthorized();
  try {
    const env = await getEnvAsync();
    await env.KV_CACHE.put(`pyf_upgrade_prompt_dismissed:${user.id}`, "1");
    return NextResponse.json({ dismissed: true });
  } catch (err) {
    log.error("dismiss_failed", { userId: user.id, err });
    return serverError();
  }
}
