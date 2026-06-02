/**
 * Manual-entry transfer auto-tagging.
 *
 * When a user adds a transaction by hand (manual create OR CSV import)
 * with no category, infer whether the row looks like an account-to-account
 * transfer and stamp it with the user's "Account transfer" system
 * category so it gets excluded from spending aggregations automatically.
 *
 * Same token set the heuristic pairing detector uses ([[pairing]]), so
 * the two paths agree on what "looks like a transfer" means.
 */

import { ensureSystemCategories } from "@/lib/categories/system";
import type { CompoundEnv } from "@/lib/db/env";

const TRANSFERISH = /\b(transfer|xfer|to\s+savings|from\s+savings|to\s+checking|from\s+checking|to\s+emergency|from\s+emergency)\b/i;

export function looksLikeTransfer(name: string, notes?: string | null): boolean {
  const combined = `${name} ${notes ?? ""}`;
  return TRANSFERISH.test(combined);
}

/**
 * Resolve the category ID for a manually-entered transaction.
 *
 * - If the caller already picked a category, returns it unchanged.
 * - Otherwise, if the name/notes look transfer-shaped, returns the
 *   user's `accountTransferId` system category.
 * - Otherwise, returns null (uncategorized).
 *
 * Best-effort: if the system-category lookup throws (D1 hiccup, race on
 * profile creation), returns the original category — never blocks the
 * insert. The daily heuristic-pairing pass can still claim the row.
 */
export async function resolveManualCategoryId(
  userId:           string,
  env:              CompoundEnv,
  explicitCategoryId: string | null,
  name:             string,
  notes?:           string | null,
): Promise<string | null> {
  if (explicitCategoryId) return explicitCategoryId;
  if (!looksLikeTransfer(name, notes)) return null;
  try {
    const sys = await ensureSystemCategories(userId, env);
    return sys.accountTransferId;
  } catch {
    return null;
  }
}
