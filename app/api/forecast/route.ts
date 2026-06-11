/**
 * GET /api/forecast — the 12-week cash-flow forecast (mobile mirror of the
 * web /app/forecast Server Component). Both call the SAME builder in
 * lib/forecast-build.ts; this route only adds bearer auth + the timezone
 * read the page gets from the middleware header.
 */

import { NextResponse } from "next/server";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { unauthorized, serverError } from "@/lib/api-error";
import { logger } from "@/lib/log";
import { buildForecastPayload } from "@/lib/forecast-build";

const log = logger.child({ module: "api.forecast" });

export async function GET(): Promise<NextResponse> {
  const user = await getApiUser();
  if (!user) return unauthorized();

  try {
    const env = await getEnvAsync();
    const timezone =
      (
        await env.DB_CORE
          .prepare("SELECT preferred_timezone FROM profiles WHERE id = ? LIMIT 1")
          .bind(user.id)
          .first<{ preferred_timezone: string | null }>()
      )?.preferred_timezone ?? null;

    const payload = await buildForecastPayload(user.id, env, timezone);
    return NextResponse.json(payload);
  } catch (err) {
    log.error("get_failed", { userId: user.id, err });
    return serverError();
  }
}
