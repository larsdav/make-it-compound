"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { createClient } from "@/lib/auth/server";
import { assertCoachAccess } from "@/lib/coach/access";
import { upsertCadence, type Cadence } from "@/lib/coach/cadence";
import { auditAction } from "@/lib/audit";

type Result = { ok: true } | { ok: false; error: string };

const CadenceSchema = z.object({
  customerId:    z.string().uuid("Invalid client id"),
  cadence:       z.enum(["weekly", "biweekly", "monthly", "quarterly", "off"], {
    message: "Cadence must be weekly, biweekly, monthly, quarterly, or off",
  }),
  nextSessionAt: z.string().datetime({ message: "Next session must be a valid timestamp" }).nullable(),
});

export async function saveCadence(input: {
  customerId:    string;
  cadence:       string;
  nextSessionAt: string | null;
}): Promise<Result> {
  const parsed = CadenceSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? "Invalid input" };
  }

  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { ok: false, error: "Not signed in" };
  const access = await assertCoachAccess(user.id, parsed.data.customerId);
  if (!access.ok)           return { ok: false, error: "Client not connected" };
  if (access.isAdminBypass) return { ok: false, error: "Admin view is read-only" };

  const res = await upsertCadence({
    coachId:       user.id,
    clientId:      parsed.data.customerId,
    cadence:       parsed.data.cadence as Cadence,
    nextSessionAt: parsed.data.nextSessionAt,
  });
  if (!res.ok) return { ok: false, error: res.error ?? "Couldn't save cadence — try again." };

  void auditAction({
    userId:       user.id,
    action:       "coach.cadence.updated",
    resourceType: "client",
    resourceId:   parsed.data.customerId,
    success:      true,
    metadata:     { cadence: parsed.data.cadence, next_session_at: parsed.data.nextSessionAt },
  });

  revalidatePath(`/coach/clients/${parsed.data.customerId}`);
  return { ok: true };
}
