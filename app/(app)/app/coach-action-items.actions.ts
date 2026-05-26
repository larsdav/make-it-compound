"use server";

/**
 * Client-side server action: flip an action item's status open<->done.
 *
 * The only mutation a client can make on coach_action_items. The lib
 * scopes by client_id (NOT coach_id) so a malicious caller passing an
 * itemId they don't own gets a no-op rather than a write to someone
 * else's row.
 */

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/auth/server";
import { setStatusByClient } from "@/lib/coach/action-items";
import { auditAction } from "@/lib/audit";

type ActionResult = { ok: true } | { ok: false; error: string };

export async function clientSetActionItemStatus(input: {
  itemId: string;
  status: "open" | "done";
}): Promise<ActionResult> {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { ok: false, error: "Not signed in" };

  await setStatusByClient(user.id, input.itemId, input.status);

  void auditAction({
    userId:       user.id,
    action:       input.status === "done" ? "client.action_item.completed" : "client.action_item.reopened",
    resourceType: "coach_action_item",
    resourceId:   input.itemId,
    success:      true,
  });

  revalidatePath("/app");
  return { ok: true };
}
