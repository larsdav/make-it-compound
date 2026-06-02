/**
 * POST /api/csp-report
 *
 * Collector for Content-Security-Policy violation reports. Public + unauth by
 * design — browsers POST here when the CSP blocks a resource (legacy
 * `report-uri` sends `{ "csp-report": {...} }` as application/csp-report;
 * modern `report-to` sends an array of `{ type, body }` as
 * application/reports+json). Both shapes are handled.
 *
 * Surfaces injection attempts + third-party/policy drift via structured logs
 * (which fan out to Sentry through lib/log). We log only the few non-sensitive
 * fields — never the full report (it can contain inline script samples) — and
 * rate-limit + size-cap so the endpoint can't be used to flood logs.
 */

import { NextResponse } from "next/server";
import { logger } from "@/lib/log";
import { rateLimit } from "@/lib/rate-limit";

const log = logger.child({ module: "csp-report" });

const MAX_BODY_BYTES = 8192;

export async function POST(request: Request): Promise<NextResponse> {
  const ip =
    request.headers.get("cf-connecting-ip") ??
    request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ??
    "unknown";
  // Generous but bounded — a real page emits a small handful of reports.
  const rl = rateLimit(`csp-report:${ip}`, 60, 60_000);
  if (!rl.allowed) return new NextResponse(null, { status: 429 });

  let body: unknown = null;
  try {
    const text = await request.text();
    if (text.length === 0 || text.length > MAX_BODY_BYTES) {
      return new NextResponse(null, { status: 204 });
    }
    body = JSON.parse(text);
  } catch {
    return new NextResponse(null, { status: 204 });
  }

  // Normalize both wire formats to a flat list of report objects.
  const items: unknown[] = Array.isArray(body) ? body : [body];
  for (const item of items.slice(0, 10)) {
    if (!item || typeof item !== "object") continue;
    const obj = item as Record<string, unknown>;
    const r = (obj.body ?? obj["csp-report"] ?? obj) as Record<string, unknown>;
    log.warn("csp_violation", {
      documentUri:       r["document-uri"] ?? r["documentURL"] ?? null,
      violatedDirective: r["violated-directive"] ?? r["effectiveDirective"] ?? null,
      blockedUri:        r["blocked-uri"] ?? r["blockedURL"] ?? null,
      // Intentionally NOT logging script-sample / source-file — may carry
      // sensitive inline content.
    });
  }

  return new NextResponse(null, { status: 204 });
}
