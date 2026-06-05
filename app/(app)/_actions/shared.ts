// Shared scaffolding for the split (app)/_actions modules. NOT a "use server"
// module — it exports plain helpers the domain action files import. Behavior is
// identical to the original single-file actions.ts; this is a structural split
// only (see specs/transactions-and-categorization.md & friends for behavior).
import { getEnvAsync } from "@/lib/cf-context";
import { openWriteSession } from "@/lib/db/server-session";
import { logger } from "@/lib/log";

export const log = logger.child({ module: "app.actions" });

// Resolve the bindings once per call. core + audit are unsharded; the ledger
// shards per-user so ledger writers open their own session via ledgerForUser.
export async function getDbs() {
  const env = await getEnvAsync();
  return {
    core:  openWriteSession(env.DB_CORE),
    audit: openWriteSession(env.DB_AUDIT),
    env,
  };
}

