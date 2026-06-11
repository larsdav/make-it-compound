/**
 * GET /api/action-items — the CLIENT's view of their coach-assigned action
 * items (mobile mirror of the web dashboard card; lib/coach/action-items
 * listForClient).
 */

import { NextResponse } from "next/server";
import { getApiUser } from "@/lib/auth/api-user";
import { listForClient } from "@/lib/coach/action-items";
import { unauthorized, serverError } from "@/lib/api-error";
import { logger } from "@/lib/log";

const log = logger.child({ module: "api.action-items" });

export async function GET() {
  const user = await getApiUser();
  if (!user) return unauthorized();
  try {
    const items = await listForClient(user.id);
    return NextResponse.json({ items });
  } catch (err) {
    log.error("list_failed", { userId: user.id, err });
    return serverError();
  }
}
