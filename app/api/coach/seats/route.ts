/**
 * GET /api/coach/seats — sponsored-seat usage for the signed-in coach
 * (plan allotment, active seats, overage count + unit price). Backs the
 * coach billing tab + invite screen seat meter on web and mobile.
 */

import { NextResponse } from "next/server";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { unauthorized, notFound, serverError } from "@/lib/api-error";
import { getSeatUsage } from "@/lib/coach/sponsorship";
import { logger } from "@/lib/log";
import type { CoachSeatUsageResponse } from "@/schemas/api/responses";

const log = logger.child({ module: "api.coach.seats" });

export async function GET() {
  const user = await getApiUser();
  if (!user) return unauthorized();

  try {
    const env = await getEnvAsync();
    const role = await env.DB_CORE
      .prepare("SELECT role FROM profiles WHERE id = ? LIMIT 1")
      .bind(user.id)
      .first<{ role: string | null }>();
    if (role?.role !== "coach" && role?.role !== "admin") return notFound();

    const usage: CoachSeatUsageResponse = await getSeatUsage(user.id);
    return NextResponse.json(usage);
  } catch (err) {
    log.error("seat_usage_failed", { coachId: user.id, err });
    return serverError();
  }
}
