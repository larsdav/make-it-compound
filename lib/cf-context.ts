// Single entry point for accessing the Cloudflare Worker environment from
// inside Next.js code. Wraps `getCloudflareContext` from @opennextjs/cloudflare
// so route handlers, server actions, and page renders all use the same path.
//
// In local `next dev` (Node runtime, no Worker bindings), this throws unless
// the caller has configured `.dev.vars` and is running via `wrangler dev` or
// `opennextjs-cloudflare preview`. That's intentional — the DB layer cannot
// work outside the Worker.

import { getCloudflareContext } from "@opennextjs/cloudflare";
import type { CompoundEnv } from "@/lib/db/env";

export function getEnv(): CompoundEnv {
  const ctx = getCloudflareContext();
  if (!ctx?.env) {
    throw new Error(
      "Cloudflare context unavailable — code is running outside the Worker. " +
        "Use `opennextjs-cloudflare preview` or `wrangler dev` for local testing.",
    );
  }
  return ctx.env as unknown as CompoundEnv;
}

/** Async variant for code paths where the sync accessor isn't supported. */
export async function getEnvAsync(): Promise<CompoundEnv> {
  const ctx = await getCloudflareContext({ async: true });
  return ctx.env as unknown as CompoundEnv;
}
