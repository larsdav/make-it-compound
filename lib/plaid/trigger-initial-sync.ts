/**
 * triggerInitialSync — start a freshly-linked item's initial transaction sync.
 *
 * Single decision point for both initial_link sites in /api/plaid/exchange
 * (re-link + fresh link). The durable PlaidOnboardingWorkflow is the default;
 * the PLAID_QUEUE message is the fallback used when the workflow binding isn't
 * present (e.g. an environment that hasn't deployed it yet — this is how prod
 * stays on the queue until its worker ships the binding) OR when create()
 * throws. So a missing/failed workflow can never leave a link un-synced.
 */

import type { Queue, Workflow } from "@cloudflare/workers-types";
import { logger } from "@/lib/log";

const log = logger.child({ module: "plaid.trigger" });

interface TriggerEnv {
  PLAID_QUEUE: Queue<unknown>;
  /** Cross-worker binding to the consumer-hosted workflow. Absent in envs that
   *  haven't deployed it → the queue path runs. */
  WORKFLOW_PLAID_ONBOARDING?: Workflow;
}

export async function triggerInitialSync(
  env: TriggerEnv,
  itemId: string,
  userId: string,
): Promise<"workflow" | "queue"> {
  if (env.WORKFLOW_PLAID_ONBOARDING) {
    try {
      // Unique instance id per trigger so a re-link genuinely re-syncs (a
      // stable id would dedupe and skip the second link's fresh pull).
      // userId is prefixed (pseudonymous UUID, same as we log) so instances
      // are greppable by user in the Workflows dashboard — no PII in the id.
      // Workflows caps user-provided ids at 100 chars; the full Plaid item_id
      // (~37 chars) on top of the UUID + timestamp blew past it and every
      // create() failed with `instance.invalid_id` (full id lives in params).
      await env.WORKFLOW_PLAID_ONBOARDING.create({
        id: `plaid-onboard-${userId}-${itemId.slice(0, 12)}-${Date.now().toString(36)}`,
        params: { itemId, userId },
      });
      log.info("plaid_onboarding_workflow_started", { itemId, userId });
      return "workflow";
    } catch (err) {
      // Never strand the link — fall through to the proven queue path.
      log.error("plaid_workflow_create_failed_falling_back", { itemId, err });
    }
  }

  await env.PLAID_QUEUE.send({
    kind: "initial_link",
    itemId,
    userId,
    receivedAt: new Date().toISOString(),
  });
  return "queue";
}
