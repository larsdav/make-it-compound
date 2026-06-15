/**
 * PlaidOnboardingWorkflow
 *
 * Durable, checkpointed initial transaction sync for a freshly-linked bank —
 * the default onboarding path (see lib/plaid/trigger-initial-sync), with the
 * PLAID_QUEUE `initial_link` message as the fallback when this binding isn't
 * deployed in an env. ONLY runs for onboarding (fresh link / re-link); ongoing
 * webhook-driven /sync deltas keep using the queue, which is fine for the small
 * steady-state deltas.
 *
 * Hosted on the consumer worker (like AccountDeletionWorkflow) so the main
 * OpenNext worker only holds the WORKFLOW_PLAID_ONBOARDING binding (script_name)
 * to create() instances. Unlike account-deletion, the sync code already runs on
 * THIS worker, so steps call lib/plaid/sync directly (no MAIN_APP hop).
 *
 * Per-page checkpointing: each Plaid page is its own `fetch-transactions-page-${i}`
 * step. A retry
 * resumes at the FAILED page — it never re-pulls the 24-month backfill (or
 * re-runs AI categorization) for pages already done, and each page gets a fresh
 * worker CPU budget instead of fighting the 10s cap as one blob. The step
 * functions reuse the idempotent upsertTransactions/applyAccountBalances, so a
 * single-page re-run never double-counts (audited: no emails/notifications/
 * counters fire in the sync path — those live in /api/plaid/exchange).
 *
 *   load-sync-cursor → fetch-transactions-page-0 → fetch-transactions-page-1 →
 *   … → finalize-sync → pair-internal-transfers → write-audit-log →
 *   sync-recurring-streams
 */

import {
  WorkflowEntrypoint,
  type WorkflowEvent,
  type WorkflowStep,
  type WorkflowStepConfig,
} from "cloudflare:workers";
import type { D1Database } from "@cloudflare/workers-types";
import type { CompoundEnv } from "@/lib/db/env";
import type { SyncPosition, SyncPageOutcome } from "@/lib/plaid/sync";
import { logger } from "@/lib/log";

const log = logger.child({ module: "workflow.plaid-onboarding" });

export interface PlaidOnboardingParams {
  itemId: string;
  userId: string;
}

// The workflow shares the consumer worker's full binding set; we type the one
// binding touched directly (DB_AUDIT) and cast `this.env` for the sync calls,
// mirroring runSyncForItem in queue-consumer.ts.
interface PlaidOnboardingWorkflowEnv {
  DB_AUDIT: D1Database;
  [key: string]: unknown;
}

const PAGE_STEP: WorkflowStepConfig = {
  retries: { limit: 4, delay: "15 seconds", backoff: "exponential" },
  timeout: "2 minutes",
};

const SHORT_STEP: WorkflowStepConfig = {
  retries: { limit: 2, delay: "5 seconds", backoff: "exponential" },
  timeout: "60 seconds",
};

// Hard ceiling on page steps. 120 × 500 = 60k transactions — far beyond a
// 24-month history for any normal user; a runaway stops here rather than
// looping forever.
const MAX_PAGES = 120;

export class PlaidOnboardingWorkflow extends WorkflowEntrypoint<PlaidOnboardingWorkflowEnv, PlaidOnboardingParams> {
  async run(event: WorkflowEvent<PlaidOnboardingParams>, step: WorkflowStep) {
    const { itemId, userId } = event.payload;
    const env = this.env as unknown as CompoundEnv;
    log.info("onboarding_workflow_started", { itemId, userId });

    const start = await step.do<SyncPosition>("load-sync-cursor", SHORT_STEP, async () => {
      const { startSyncPosition } = await import("@/lib/plaid/sync");
      return startSyncPosition(itemId, env);
    });

    let pos: SyncPosition = start;
    let added = 0;
    let modified = 0;
    let removed = 0;
    let notReady = false;

    for (let i = 0; i < MAX_PAGES; i++) {
      // `pos` is reconstructed deterministically on replay: completed page
      // steps return their durable outcome, so the loop rebuilds the position.
      const current = pos;
      const outcome = await step.do<SyncPageOutcome>(`fetch-transactions-page-${i}`, PAGE_STEP, async () => {
        const { syncOnePage } = await import("@/lib/plaid/sync");
        return syncOnePage(itemId, current, env);
      });
      added += outcome.added;
      modified += outcome.modified;
      removed += outcome.removed;
      pos = outcome.position;
      notReady = outcome.notReady;
      if (outcome.done) {
        log.info("onboarding_sync_pages_done", { itemId, userId, pages: i + 1, added, modified, removed });
        break;
      }
    }

    await step.do<{ ok: true }>("finalize-sync", SHORT_STEP, async () => {
      const { finalizeSync } = await import("@/lib/plaid/sync");
      await finalizeSync(itemId, notReady, env);
      return { ok: true as const };
    });

    if (notReady) {
      log.info("onboarding_workflow_not_ready", { itemId, userId });
    }

    // Skip pairing + audit when the item wasn't ready — there's nothing synced
    // yet; a webhook will re-run the whole onboarding.
    if (!notReady) {
      await step.do<{ ok: true }>("pair-internal-transfers", SHORT_STEP, async () => {
        const { runPairingForUser } = await import("@/lib/plaid/sync");
        await runPairingForUser(userId, env);
        return { ok: true as const };
      });

      await step.do<{ ok: true }>("write-audit-log", SHORT_STEP, async () => {
        const { insertAuditRowWithEnv } = await import("@/lib/audit-core");
        await insertAuditRowWithEnv(this.env.DB_AUDIT, {
          userId,
          action: "plaid.sync",
          success: true,
          metadata: { itemId, trigger: "workflow", added, modified, removed },
        });
        return { ok: true as const };
      });

      // Pull Plaid recurring streams now that history is loaded — so a
      // freshly-linked item surfaces Plaid-detected subscriptions without
      // waiting for the RECURRING_TRANSACTIONS webhook. Own step so a
      // transient Plaid error retries in isolation and never re-pulls
      // transactions. Best-effort: a permanent failure (e.g. product not
      // yet ready) leaves the webhook path to fill it in later.
      await step.do<{ ok: true }>("sync-recurring-streams", SHORT_STEP, async () => {
        const { syncRecurringStreams } = await import("@/lib/plaid/recurring");
        await syncRecurringStreams(itemId, env);
        return { ok: true as const };
      });

      // Pull investment holdings now too. We request `investments` as an
      // additional_consented_product (not an initialized `products` entry),
      // so Plaid never initializes the Investments product or fires a HOLDINGS
      // webhook until we call /investments/holdings/get the first time —
      // without this, account_holdings stays empty forever for every connected
      // investment account. This call both populates the table and initializes
      // the product so ongoing HOLDINGS webhooks follow. Own step (transient
      // Plaid errors retry in isolation); gated internally by
      // PLAID_INVESTMENTS_ENABLED; best-effort like recurring.
      await step.do<{ ok: true }>("sync-investment-holdings", SHORT_STEP, async () => {
        const { syncInvestmentHoldings } = await import("@/lib/plaid/investments");
        await syncInvestmentHoldings(itemId, env);
        return { ok: true as const };
      });
    }

    log.info("onboarding_workflow_completed", { itemId, userId, added, modified, removed, notReady });
    return { ok: true as const, itemId, userId, added, modified, removed, notReady };
  }
}
