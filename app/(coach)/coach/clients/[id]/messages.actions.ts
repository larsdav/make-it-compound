"use server";

/**
 * Coach-side messaging actions. Coach can send + mark thread read.
 * Admin bypass is refused for sending (read-only boundary).
 */

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/auth/server";
import { getEnvAsync } from "@/lib/cf-context";
import { assertCoachAccess, logCoachAccess } from "@/lib/coach/access";
import { dbSendCoachMessage, dbMarkThreadRead } from "@/lib/mutations/coach-messages";
import { auditAction } from "@/lib/audit";
import { rateLimit } from "@/lib/rate-limit";

type Result = { ok: true; id?: string } | { ok: false; error: string };

export async function sendCoachMessage(input: {
  customerId: string;
  body:       string;
}): Promise<Result> {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { ok: false, error: "Not signed in" };

  const access = await assertCoachAccess(user.id, input.customerId);
  if (!access.ok)              return { ok: false, error: "Client not connected" };
  if (access.isAdminBypass)    return { ok: false, error: "Admin view is read-only for messaging" };

  // Per-coach burst cap so a runaway client can't spam.
  const rl = rateLimit(`coach-msg:${user.id}:${input.customerId}`, 60, 60_000);
  if (!rl.allowed) return { ok: false, error: "You're sending messages too fast — slow down" };

  const env = await getEnvAsync();
  const me = await env.DB_CORE
    .prepare("SELECT full_name FROM profiles WHERE id = ? LIMIT 1")
    .bind(user.id)
    .first<{ full_name: string | null }>();

  const res = await dbSendCoachMessage({
    coachId:    user.id,
    clientId:   input.customerId,
    senderRole: "coach",
    body:       input.body,
    senderName: me?.full_name ?? null,
  });
  if (!res.ok) return { ok: false, error: res.error };

  void auditAction({
    userId:       user.id,
    action:       "coach.message.sent",
    resourceType: "client",
    resourceId:   input.customerId,
    success:      true,
    metadata:     { message_id: res.id },
  });
  void logCoachAccess({
    coachId: user.id, customerId: input.customerId, action: "message.send", metadata: { message_id: res.id },
  });

  revalidatePath(`/coach/clients/${input.customerId}`);
  revalidatePath("/app/coach-thread");
  return { ok: true, id: res.id };
}

export async function markCoachThreadRead(customerId: string): Promise<Result> {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { ok: false, error: "Not signed in" };
  const access = await assertCoachAccess(user.id, customerId);
  if (!access.ok) return { ok: false, error: "Client not connected" };

  await dbMarkThreadRead(user.id, customerId, "coach");
  revalidatePath(`/coach/clients/${customerId}`);
  return { ok: true };
}
