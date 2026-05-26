"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/auth/server";
import { assertCoachAccess } from "@/lib/coach/access";
import { upsertCadence, type Cadence } from "@/lib/coach/cadence";
import { auditAction } from "@/lib/audit";

type Result = { ok: true } | { ok: false; error: string };

const ALLOWED: Cadence[] = ["weekly", "biweekly", "monthly", "quarterly", "off"];

export async function saveCadence(input: {
  customerId:    string;
  cadence:       string;
  nextSessionAt: string | null;
}): Promise<Result> {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { ok: false, error: "Not signed in" };
  const access = await assertCoachAccess(user.id, input.customerId);
  if (!access.ok)           return { ok: false, error: "Client not connected" };
  if (access.isAdminBypass) return { ok: false, error: "Admin view is read-only" };

  if (!ALLOWED.includes(input.cadence as Cadence)) {
    return { ok: false, error: "Invalid cadence" };
  }

  const res = await upsertCadence({
    coachId:       user.id,
    clientId:      input.customerId,
    cadence:       input.cadence as Cadence,
    nextSessionAt: input.nextSessionAt,
  });
  if (!res.ok) return { ok: false, error: res.error ?? "save_failed" };

  void auditAction({
    userId:       user.id,
    action:       "coach.cadence.updated",
    resourceType: "client",
    resourceId:   input.customerId,
    success:      true,
    metadata:     { cadence: input.cadence, next_session_at: input.nextSessionAt },
  });

  revalidatePath(`/coach/clients/${input.customerId}`);
  return { ok: true };
}
