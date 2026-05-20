import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getRequestUser } from "@/lib/auth/request-user";
import { getEnvAsync } from "@/lib/cf-context";
import { apiError } from "@/lib/api-error";
import { createHouseholdInvitation } from "@/lib/household";
import { createClient } from "@/lib/auth/server";
import { rateLimit } from "@/lib/rate-limit";

const schema = z.object({
  email:         z.string().email().max(254),
  householdName: z.string().max(60).optional(),
});

export async function POST(request: NextRequest): Promise<NextResponse> {
  const user = await getRequestUser();
  if (!user) return apiError(401, "Unauthorized");

  // Rate limit: 5 invitations per user per hour
  const rl = rateLimit(`household-invite:${user.id}`, 5, 60 * 60 * 1000);
  if (!rl.allowed) {
    return apiError(429, "Too many invitations. Try again later.");
  }

  let body: z.infer<typeof schema>;
  try {
    body = schema.parse(await request.json());
  } catch {
    return apiError(400, "Invalid request body");
  }

  const env = await getEnvAsync();

  // Get the owner's email + name from Supabase (authoritative email source)
  const supabase = await createClient();
  const { data: { user: sbUser } } = await supabase.auth.getUser();
  const ownerEmail = sbUser?.email ?? "";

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
    return apiError(400, result.reason ?? "Could not send invitation");
  }

  return NextResponse.json({ ok: true });
}
