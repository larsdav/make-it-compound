/**
 * GET /api/assignments — the signed-in CLIENT's homework list (dismissed
 * rows hidden). Mirror of the dashboard HomeworkCard's server read.
 */

import { NextResponse } from "next/server";
import { getApiUser } from "@/lib/auth/api-user";
import { listAssignmentsForClient } from "@/lib/coach/assignments";
import { unauthorized, serverError } from "@/lib/api-error";
import { logger } from "@/lib/log";
import type { AssignmentsResponse } from "@/schemas/api/responses";

const log = logger.child({ module: "api.assignments" });

export async function GET() {
  const user = await getApiUser();
  if (!user) return unauthorized();

  try {
    const body: AssignmentsResponse = {
      assignments: await listAssignmentsForClient(user.id),
    };
    return NextResponse.json(body);
  } catch (err) {
    log.error("list_failed", { userId: user.id, err });
    return serverError();
  }
}
