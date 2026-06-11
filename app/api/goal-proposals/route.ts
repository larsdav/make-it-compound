/**
 * GET /api/goal-proposals — the CLIENT's open proposals from their coach
 * (mobile mirror; lib/coach/goal-proposals listOpenForClient).
 */

import { NextResponse } from "next/server";
import { getApiUser } from "@/lib/auth/api-user";
import { listOpenForClient } from "@/lib/coach/goal-proposals";
import { unauthorized, serverError } from "@/lib/api-error";
import { logger } from "@/lib/log";

const log = logger.child({ module: "api.goal-proposals" });

export async function GET() {
  const user = await getApiUser();
  if (!user) return unauthorized();
  try {
    const proposals = await listOpenForClient(user.id);
    return NextResponse.json({ proposals });
  } catch (err) {
    log.error("list_failed", { userId: user.id, err });
    return serverError();
  }
}
