import { NextRequest, NextResponse } from "next/server";
import { logger } from "@/lib/log";

const log = logger.child({ module: "api.vitals" });

const VALID_METRICS = new Set(["LCP", "CLS", "INP", "FCP", "TTFB"]);
const VALID_RATINGS = new Set(["good", "needs-improvement", "poor"]);

/**
 * POST /api/vitals — receives Core Web Vitals from the browser (sendBeacon).
 *
 * The body is a single metric payload from next/web-vitals. We log it at
 * info level so it appears in `wrangler tail` alongside server-side events
 * and flows through to Sentry logs for real-user monitoring.
 *
 * This endpoint intentionally has no auth — vitals are non-sensitive and
 * beacon calls can't carry cookies. Rate limiting is applied by Cloudflare's
 * WAF and the project-wide per-IP middleware is not invoked for this route.
 */
export async function POST(req: NextRequest): Promise<NextResponse> {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ ok: false }, { status: 400 });
  }

  if (
    typeof body !== "object" ||
    body === null ||
    typeof (body as Record<string, unknown>).name !== "string" ||
    typeof (body as Record<string, unknown>).value !== "number"
  ) {
    return NextResponse.json({ ok: false }, { status: 400 });
  }

  const { name, value, id, rating } = body as {
    name: string;
    value: number;
    id?: string;
    rating?: string;
  };

  if (!VALID_METRICS.has(name)) {
    return NextResponse.json({ ok: false }, { status: 400 });
  }

  log.info("web_vital", {
    metric:  name,
    value,
    id:      typeof id === "string" ? id : undefined,
    rating:  typeof rating === "string" && VALID_RATINGS.has(rating) ? rating : undefined,
  });

  return NextResponse.json({ ok: true });
}
