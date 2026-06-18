"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { toUserMessage } from "@/lib/errors";
import { requireRequestUser } from "@/lib/auth/request-user";
import { flushBookmark } from "@/lib/db/server-session";
import { auditAction } from "@/lib/audit";
import { getBudgetOwnerId } from "@/lib/budget-methods/household";
import {
  listMerchantAutomapEntries,
  setMerchantAutomapOverride,
  type MerchantAutomapListEntry,
} from "@/lib/budget-methods/merchant-automap";
import { getDbs } from "./shared";

const inputSchema = z.object({
  merchant: z.string().min(1).max(200),
  abstain:  z.boolean(),
});

export type MerchantAutomapActionResult =
  | { ok: true; merchants: MerchantAutomapListEntry[] }
  | { ok: false; error: string };

/**
 * List the budget owner's merchant auto-categorization overrides (defaults +
 * custom rows) — the web mirror of GET /api/settings/merchant-automap.
 */
export async function listMerchantAutomapAction(): Promise<MerchantAutomapActionResult> {
  try {
    const user = await requireRequestUser();
    const { core, env } = await getDbs();
    const ownerId = await getBudgetOwnerId(env, user.id);
    const merchants = await listMerchantAutomapEntries(core, ownerId);
    return { ok: true, merchants };
  } catch (err) {
    return { ok: false, error: toUserMessage(err) };
  }
}

/**
 * Set one merchant's auto-categorization preference. `abstain=true` = never
 * auto-categorize (always manual review). Owner-scoped (Gap 2): a household
 * partner edits the shared list. Web mirror of POST
 * /api/settings/merchant-automap.
 */
export async function setMerchantAutomapAction(
  input: z.input<typeof inputSchema>,
): Promise<MerchantAutomapActionResult> {
  const parsed = inputSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: "Invalid input" };
  try {
    const user = await requireRequestUser();
    const { core, env } = await getDbs();
    const ownerId = await getBudgetOwnerId(env, user.id);
    const { merchantNormalized } = await setMerchantAutomapOverride(
      core, ownerId, parsed.data.merchant, parsed.data.abstain,
    );
    void auditAction({
      userId:       user.id,
      action:       "merchant_automap.override.set",
      resourceType: "merchant_automap_override",
      resourceId:   merchantNormalized,
      success:      true,
      metadata:     { abstain: parsed.data.abstain },
    });
    const merchants = await listMerchantAutomapEntries(core, ownerId);
    await flushBookmark(core);
    revalidatePath("/app/settings/budget");
    return { ok: true, merchants };
  } catch (err) {
    return { ok: false, error: toUserMessage(err) };
  }
}
