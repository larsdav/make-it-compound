/**
 * POST /api/mobile/diagnostic — native-client crash/diagnostic reporting
 * (2026-07-27, the iOS sign-out crash investigation).
 *
 * Why this exists: the mobile Sentry pipeline on iOS has delivered ZERO events
 * since build 57 (Android works), and locally-archived builds 58–66 were baked
 * without an `expo-channel-name` header so they can't receive EAS Updates
 * either — a fatal error on an iOS device is invisible to us. This route is
 * the fallback channel the client's sign-out crash trap
 * (mobile/lib/signout-trap.ts) reports through: it rides our own API, which
 * demonstrably works from every install.
 *
 * Deliberately minimal: authed (bearer), rate-limited, size-capped, and writes
 * ONLY to the structured observability log (`captureException` — visible in
 * `wrangler tail` and Sentry's attachLogs). No D1 row, no PII beyond what the
 * client puts in the message (the trap sends error name/message/stack + a
 * step breadcrumb, never financial data).
 *
 * Mobile-only surface — there is deliberately no web mirror (web has working
 * Sentry; this is a native-client escape hatch).
 *
 * Body: { kind: string ≤64, message: string ≤2000, stack?: string ≤8000,
 *         step?: string ≤64, build?: string ≤32, platform?: "ios"|"android" }
 *   →  { ok: true }
 */

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getApiUser } from "@/lib/auth/api-user";
import { rateLimit } from "@/lib/rate-limit";
import { captureException, captureMessage } from "@/lib/observability";
import { unauthorized, badRequest, rateLimited } from "@/lib/api-error";

const bodySchema = z.object({
  kind: z.string().min(1).max(64),
  message: z.string().min(1).max(2000),
  stack: z.string().max(8000).optional(),
  step: z.string().max(64).optional(),
  build: z.string().max(32).optional(),
  platform: z.enum(["ios", "android"]).optional(),
});

export async function POST(req: NextRequest) {
  const user = await getApiUser();
  if (!user) return unauthorized();

  // Tight cap — this is a crash reporter, not telemetry. A runaway client
  // retry loop must not be able to flood the logs.
  const rl = rateLimit(`mobile-diagnostic:${user.id}`, 10, 60_000);
  if (!rl.allowed) {
    const retryAfter = Math.max(1, Math.ceil((rl.resetAt - Date.now()) / 1000));
    return rateLimited(retryAfter);
  }

  let raw: unknown;
  try { raw = await req.json(); } catch { return badRequest("Invalid JSON"); }
  const parsed = bodySchema.safeParse(raw);
  if (!parsed.success) return badRequest("Invalid body", parsed.error.flatten());
  const { kind, message, stack, step, build, platform } = parsed.data;

  // Level by kind (2026-07-28): only genuine failures are error-level.
  // The sign-out trap also sends healthy-path breadcrumbs (begin/step) —
  // logging those via captureException made every NORMAL sign-out emit
  // several error events with a fabricated worker-side stack (the client
  // sends none for breadcrumbs). Failures keep the Error shape + the
  // client-provided stack; breadcrumbs become info-level messages.
  const isFailure = /(_fatal|_hang|_error)$/.test(kind);
  if (isFailure) {
    const err = new Error(message);
    err.name = `MobileDiagnostic:${kind}`;
    // Only the client's stack is meaningful — never let new Error() capture
    // worker frames that look like a server crash.
    err.stack = stack ?? `${err.name}: ${message}`;
    captureException(err, {
      source: "mobile-diagnostic",
      userId: user.id,
      fingerprint: ["mobile-diagnostic", kind],
      extra: { step, build, platform },
    });
  } else {
    captureMessage(`${kind}: ${message}`, "info", {
      source: "mobile-diagnostic",
      userId: user.id,
      fingerprint: ["mobile-diagnostic", kind],
      extra: { step, build, platform },
    });
  }

  return NextResponse.json({ ok: true });
}
