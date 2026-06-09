"use server";

/**
 * Client-side messaging actions. Client can send + mark thread read.
 * Resolves the coach id from the active coach_connections row server-side
 * so the client never passes a coach_id from the request body.
 */

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/auth/server";
import { getEnvAsync } from "@/lib/cf-context";
import { dbSendCoachMessage, dbMarkThreadRead } from "@/lib/mutations/coach-messages";
import { auditAction } from "@/lib/audit";
import { rateLimit } from "@/lib/rate-limit";

type Result = { ok: true; id?: string } | { ok: false; error: string };

async function getActiveCoachId(userId: string): Promise<string | null> {
  const env = await getEnvAsync();
  const row = await env.DB_CORE
    .prepare(
      `SELECT coach_id FROM coach_connections
       WHERE customer_id = ? AND status = 'active' LIMIT 1`,
    )
    .bind(userId)
    .first<{ coach_id: string }>();
  return row?.coach_id ?? null;
}

export async function sendClientMessage(input: { body: string }): Promise<Result> {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { ok: false, error: "Not signed in" };

  const coachId = await getActiveCoachId(user.id);
  if (!coachId) return { ok: false, error: "You're not connected to a coach" };

  const rl = rateLimit(`client-msg:${user.id}`, 60, 60_000);
  if (!rl.allowed) return { ok: false, error: "Slow down — try again in a minute" };

  const env2 = await getEnvAsync();
  const me = await env2.DB_CORE
    .prepare("SELECT full_name FROM profiles WHERE id = ? LIMIT 1")
    .bind(user.id)
    .first<{ full_name: string | null }>();

  const res = await dbSendCoachMessage({
    coachId,
    clientId:   user.id,
    senderRole: "client",
    body:       input.body,
    senderName: me?.full_name ?? null,
  });
  if (!res.ok) return { ok: false, error: res.error };

  void auditAction({
    userId:       user.id,
    action:       "client.message.sent",
    resourceType: "coach_connection",
    resourceId:   coachId,
    success:      true,
  });

  revalidatePath("/app/coach-thread");
  return { ok: true, id: res.id };
}

export async function markClientThreadRead(): Promise<Result> {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { ok: false, error: "Not signed in" };

  const coachId = await getActiveCoachId(user.id);
  if (!coachId) return { ok: true };  // No-op when no coach.

  await dbMarkThreadRead(coachId, user.id, "client");
  revalidatePath("/app/coach-thread");
  return { ok: true };
}
