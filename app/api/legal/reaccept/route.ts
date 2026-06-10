/**
 * POST /api/legal/reaccept — { accepted: true }
 *
 * REST mirror of the web `reacceptLegal` Server Action for the mobile
 * re-acceptance gate (the web middleware's /app/legal/reaccept redirect only
 * covers the cookie path; mobile learns about stale docs via
 * `staleLegalDocs` on GET /api/mobile/boot and accepts here). Both surfaces
 * call lib/legal/reaccept-write.ts, so stamping + audit are identical.
 *
 * Idempotent: when nothing is stale the call succeeds with reaccepted: [].
 */

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getApiUser } from "@/lib/auth/api-user";
import { unauthorized, badRequest, serverError } from "@/lib/api-error";
import { reacceptStaleLegalDocs } from "@/lib/legal/reaccept-write";

const bodySchema = z.object({
  // The durable write requires an explicit, literal acceptance — same
  // server-side checkbox enforcement as the web action.
  accepted: z.literal(true),
});

export async function POST(req: NextRequest) {
  const user = await getApiUser();
  if (!user) return unauthorized();

  let raw: unknown;
  try { raw = await req.json(); } catch { return badRequest("Invalid JSON"); }
  const parsed = bodySchema.safeParse(raw);
  if (!parsed.success) {
    return badRequest("Please accept the updated terms to continue.", parsed.error.flatten());
  }

  const ip =
    req.headers.get("cf-connecting-ip") ??
    req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ??
    null;
  const ua = req.headers.get("user-agent");

  const result = await reacceptStaleLegalDocs(user.id, { ip, ua, surface: "mobile" });
  if (!result.ok) return serverError();

  return NextResponse.json({ ok: true, reaccepted: result.stale });
}
