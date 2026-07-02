/**
 * AccountDeletionWorkflow
 *
 * Cloudflare Workflow that drives the final hard-delete sequence for a user
 * whose 7-day soft-delete grace period has expired.
 *
 * Why a workflow:
 *   • Per-step durable retry with exponential backoff — a transient Plaid
 *     5xx or Supabase admin timeout no longer kills the run.
 *   • Resumable across worker restarts / deploys. Mid-deletion crashes pick
 *     up where they left off instead of leaving the user half-deleted with
 *     a live Plaid token still billing.
 *   • Each step is a small idempotent helper on the main worker — failure
 *     of one step is bounded.
 *
 * Architecture: lives on the consumer worker so the main worker (OpenNext)
 * doesn't have to host a custom class. Each step is a fetch() into the main
 * worker's /api/internal/account-deletion/step dispatcher via the MAIN_APP
 * service binding. The dispatcher runs the actual deletion helper.
 *
 * Triggered from /api/jobs/hard-delete (main worker) via the
 * WORKFLOW_ACCOUNT_DELETION binding. Instance ids are stable per (user, day)
 * so the hourly cron's create() calls dedupe naturally.
 *
 * Errored-instance recovery (the delete-d1 point of no return):
 *   delete-d1 erases the profiles row, which is what findDueDeletions selects
 *   on — so if a LATER step (remove-marketing / delete-auth) exhausts its
 *   retries and this instance errors, the hourly drain could never re-dispatch
 *   the user and the Supabase auth identity would persist (magic-link into a
 *   ghost account). The step helpers on the main worker therefore keep a
 *   durable KV tombstone (`deletion-pending:<userId>`, lib/lifecycle/deletion.ts):
 *   written with a must-succeed put at the top of the delete-d1 helper (before
 *   the first destructive statement), cleared only when delete-auth confirms
 *   (delete-auth runs after remove-marketing, so both are covered), and ALSO
 *   cleared by the lookup-user helper when the auth identity is already gone
 *   (that's why a re-dispatched run's early `user_not_found` return below is
 *   safe — the stale tombstone was just dropped). findDueDeletions merges
 *   stale tombstones (>1h old) into the drain and Sentry-alerts on them, so an
 *   errored instance is re-dispatched — with a fresh per-day instance id at
 *   the latest on the next UTC day — and every step re-runs idempotently to
 *   completion. This workflow needs no KV binding of its own: the tombstone
 *   lives in the MAIN worker's KV_CACHE (same physical namespace, and both the
 *   writer steps and the drain run there via the step dispatcher).
 */

import {
  WorkflowEntrypoint,
  type WorkflowEvent,
  type WorkflowStep,
  type WorkflowStepConfig,
} from "cloudflare:workers";
import type { Fetcher } from "@cloudflare/workers-types";
import { logger } from "@/lib/log";

const log = logger.child({ module: "workflow.account-deletion" });

export interface AccountDeletionParams {
  userId: string;
}

interface AccountDeletionWorkflowEnv {
  MAIN_APP: Fetcher;
  JOBS_TRIGGER_SECRET: string;
}

const STEP_CONFIG: WorkflowStepConfig = {
  retries: {
    limit:   3,
    delay:   "10 seconds",
    backoff: "exponential",
  },
  // Cap each step well below the default 5-min worker budget so a hung
  // Plaid call doesn't burn 15 min (5 min × 3 retries) per stuck user.
  // 60s is plenty for any single deletion step — the longest is Plaid
  // revocation, which through callPlaid is bounded to ~10s × items.
  timeout: "60 seconds",
};

interface LookupResult { exists: boolean; email: string | null }
interface RevokeResult { revoked: number; failed: number }
interface CancelBillingResult { cancelled: number; skipped: number }
interface R2Result        { deleted: number }
interface MarketingResult { removed: boolean }
interface AuthResult   { idempotent: boolean }
interface OkResult     { ok: true }

export class AccountDeletionWorkflow extends WorkflowEntrypoint<AccountDeletionWorkflowEnv, AccountDeletionParams> {
  async run(event: WorkflowEvent<AccountDeletionParams>, step: WorkflowStep) {
    const { userId } = event.payload;
    log.info("deletion_workflow_started", { userId });

    const lookup = await step.do<LookupResult>("lookup-user", STEP_CONFIG, async () =>
      callStep<LookupResult>(this.env, "lookup", { userId }),
    );

    if (!lookup.exists) {
      log.warn("deletion_workflow_user_not_found", { userId });
      return { ok: true, reason: "user_not_found" as const, userId };
    }
    const email = lookup.email;

    const revoke = await step.do<RevokeResult>("revoke-plaid-tokens", STEP_CONFIG, async () =>
      callStep<RevokeResult>(this.env, "revoke-plaid", { userId }),
    );
    log.info("deletion_step_plaid_revoked", { userId, revoked: revoke.revoked, failed: revoke.failed });

    // MUST precede delete-d1: cancelling the processor subscription needs the
    // billing_subscription_ref that delete-d1 wipes. Skipping this is what let a
    // deleted account keep getting billed (2026-06-17 double-bill incident).
    const billing = await step.do<CancelBillingResult>("cancel-billing", STEP_CONFIG, async () =>
      callStep<CancelBillingResult>(this.env, "cancel-billing", { userId }),
    );
    log.info("deletion_step_billing_cancelled", { userId, cancelled: billing.cancelled, skipped: billing.skipped });

    await step.do<OkResult>("delete-ai-embeddings", STEP_CONFIG, async () => {
      await callStep(this.env, "delete-embeddings", { userId });
      return { ok: true as const };
    });
    log.info("deletion_step_embeddings_deleted", { userId });

    // Honest no-op (gotrue only revokes by JWT, unavailable here): the global
    // revoke happened at scheduleDeletion with the caller's JWT, and the final
    // delete-supabase-auth step destroys all sessions. Step retained so the
    // workflow shape/journal is unchanged.
    await step.do<OkResult>("revoke-sessions", STEP_CONFIG, async () =>
      callStep<OkResult>(this.env, "sign-out", { userId }),
    );
    log.info("deletion_step_signed_out", { userId });

    // R2 BEFORE delete-d1 — the avatar keys are read off profiles, which
    // delete-d1 wipes. Removes transaction cold-archives, export files,
    // monthly-report PDFs, and avatar objects (no cross-DB cascade reaches R2).
    const r2 = await step.do<R2Result>("delete-r2-objects", STEP_CONFIG, async () =>
      callStep<R2Result>(this.env, "delete-r2", { userId }),
    );
    log.info("deletion_step_r2_deleted", { userId, deleted: r2.deleted });

    // POINT OF NO RETURN for the profiles-based drain: this step erases the
    // profiles row findDueDeletions selects on. The delete-d1 helper writes
    // the durable `deletion-pending:<userId>` KV tombstone BEFORE its first
    // destructive statement (and captures/lapses any coach sponsored seats),
    // so if a later step errors out this instance, the hourly drain still
    // re-dispatches the user from the tombstone list. See the header comment.
    await step.do<OkResult>("delete-d1-data", STEP_CONFIG, async () =>
      callStep<OkResult>(this.env, "delete-d1", { userId }),
    );
    log.info("deletion_step_d1_wiped", { userId });

    // GDPR erasure — drop the user from the Resend marketing audience so a
    // deleted account never reappears in a broadcast. Best-effort.
    const marketing = await step.do<MarketingResult>("remove-marketing-contact", STEP_CONFIG, async () =>
      callStep<MarketingResult>(this.env, "remove-marketing", { userId, email }),
    );
    log.info("deletion_step_marketing_removed", { userId, removed: marketing.removed });

    // Success here also clears the deletion tombstone (inside the helper) —
    // remove-marketing already completed above, so recovery is no longer
    // needed once the auth identity is confirmed gone.
    const auth = await step.do<AuthResult>("delete-supabase-auth", STEP_CONFIG, async () =>
      callStep<AuthResult>(this.env, "delete-auth", { userId, email }),
    );
    log.info("deletion_step_auth_deleted", { userId, idempotent: auth.idempotent });

    await step.do<OkResult>("send-confirmation-email", STEP_CONFIG, async () =>
      callStep<OkResult>(this.env, "send-email", { userId, email }),
    );

    log.info("deletion_workflow_completed", { userId, plaidItemsRevoked: revoke.revoked, plaidItemsFailed: revoke.failed });
    return {
      ok:                true,
      userId,
      plaidItemsRevoked: revoke.revoked,
      plaidItemsFailed:  revoke.failed,
      idempotent:        auth.idempotent,
    };
  }
}

async function callStep<T>(
  env: AccountDeletionWorkflowEnv,
  step: string,
  payload: Record<string, unknown>,
): Promise<T> {
  if (!env.MAIN_APP || !env.JOBS_TRIGGER_SECRET) {
    throw new Error(`account-deletion step ${step} missing bindings (MAIN_APP or JOBS_TRIGGER_SECRET)`);
  }
  const res = await env.MAIN_APP.fetch(
    "https://make-it-compound/api/internal/account-deletion/step",
    {
      method:  "POST",
      headers: {
        Authorization:  `Bearer ${env.JOBS_TRIGGER_SECRET}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ step, ...payload }),
    },
  );
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`account-deletion step ${step} failed: ${res.status} ${text}`);
  }
  return (await res.json()) as T;
}
