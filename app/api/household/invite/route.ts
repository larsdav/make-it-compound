import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { apiError } from "@/lib/api-error";
import { createHouseholdInvitation } from "@/lib/household";
import { auditAction } from "@/lib/audit";
import { rateLimitKv } from "@/lib/rate-limit";

const schema = z.object({
  email:         z.string().email().max(254),
  householdName: z.string().max(60).optional(),
});

export async function POST(request: NextRequest): Promise<Response> {
  const user = await getApiUser();
  if (!user) return apiError(401, "Unauthorized", { code: "unauthorized" });

  const env = await getEnvAsync();

  // KV-backed so the 5/hour cap holds across edge isolates — each invitation
  // sends a Resend email to a caller-supplied address; a per-isolate limiter
  // resets per colo and would let multi-PoP requests blow the email budget.
  const rl = await rateLimitKv(env.KV_CACHE, `household-invite:${user.id}`, 5, 60 * 60 * 1000);
  if (!rl.allowed) {
    return apiError(429, "Too many invitations. Try again later.", { code: "rate_limited" });
  }

  let body: z.infer<typeof schema>;
  try {
    body = schema.parse(await request.json());
  } catch {
    return apiError(400, "Invalid request body", { code: "bad_request" });
  }

  // user.email is from the same verified Supabase session, set by getApiUser().
  const ownerEmail = user.email;

  const profile = await env.DB_CORE
    .prepare("SELECT full_name FROM profiles WHERE id = ? LIMIT 1")
    .bind(user.id)
    .first<{ full_name: string | null }>();

  const result = await createHouseholdInvitation(
    user.id,
    ownerEmail,
    profile?.full_name ?? null,
    body.email,
    body.householdName ?? null,
    env,
  );

  if (!result.ok) {
    return apiError(400, result.reason ?? "Could not send invitation", { code: result.code });
  }

  void auditAction({
    userId:       user.id,
    action:       "household.invite_sent",
    resourceType: "household",
    success:      true,
    metadata:     { invited_email: body.email.toLowerCase() },
  });

  return NextResponse.json({ ok: true });
}
