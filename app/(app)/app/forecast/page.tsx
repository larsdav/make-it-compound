import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getRequestUser } from "@/lib/auth/request-user";
import { getRequestProfile } from "@/lib/auth/request-profile";
import { getEnvAsync } from "@/lib/cf-context";
import { buildForecastPayload } from "@/lib/forecast-build";
import { ForecastClient } from "./ForecastClient";

export const metadata: Metadata = {
  title: "Cash-Flow Forecast",
  robots: { index: false, follow: false },
};

// The 12-week projection itself lives in lib/forecast-build.ts — shared with
// the mobile mirror GET /api/forecast so the two surfaces can never drift.
export default async function ForecastPage() {
  const user = await getRequestUser();
  if (!user) redirect("/login");

  const env = await getEnvAsync();
  // Timezone from the middleware-stamped profile header — no D1 read on the
  // hot path. Falls back to a direct read if the header isn't present.
  const cachedProfile = await getRequestProfile();
  const timezone = cachedProfile
    ? cachedProfile.preferredTimezone
    : ((
        await env.DB_CORE
          .prepare("SELECT preferred_timezone FROM profiles WHERE id = ? LIMIT 1")
          .bind(user.id)
          .first<{ preferred_timezone: string | null }>()
      )?.preferred_timezone ?? null);

  const payload = await buildForecastPayload(user.id, env, timezone);

  return <ForecastClient payload={payload} />;
}
