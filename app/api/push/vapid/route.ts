/**
 * GET /api/push/vapid — the VAPID public key the browser needs to subscribe.
 *
 * Served from a runtime endpoint rather than a NEXT_PUBLIC_ build var because
 * this app's public config lives in wrangler `vars` (runtime), not the build
 * environment — see how wrangler.jsonc carries every NEXT_PUBLIC_* value. The
 * public key is, by design, public (it's handed to every push service), so no
 * auth gate. Returns 404 when push isn't configured so the client cleanly
 * hides the "enable notifications" affordance.
 */

import { NextResponse } from "next/server";
import { getEnvAsync } from "@/lib/cf-context";
import { notFound } from "@/lib/api-error";

export async function GET() {
  const env = await getEnvAsync();
  const publicKey = (env as unknown as { VAPID_PUBLIC_KEY?: string }).VAPID_PUBLIC_KEY;
  if (!publicKey) return notFound("Push not configured");
  return NextResponse.json(
    { publicKey },
    { headers: { "Cache-Control": "public, max-age=3600" } },
  );
}
