/**
 * Compound Queue consumer worker.
 *
 * Hosts the consumers for `compound-plaid-queue`, `compound-billing-queue`,
 * and `compound-email-queue`. Deployed as a SEPARATE worker from the main
 * Next.js app because OpenNext owns that worker's entry — see
 * `wrangler.consumer.jsonc` for the deployment config.
 *
 * Each consumer is intentionally thin: it pulls the message, calls into
 * shared lib code (the same code paths the legacy /api/jobs/process route
 * uses), and acks. Cloudflare Queues handles retry / backoff / DLQ.
 *
 * IMPORTANT: this worker imports from `@/lib/*` but cannot use
 * `getCloudflareContext` — that's an OpenNext concept. Bindings arrive
 * directly via the `env` parameter of each handler.
 */

import type {
  D1Database,
  Fetcher,
  KVNamespace,
  MessageBatch,
  Queue,
  Ai,
  VectorizeIndex,
  R2Bucket,
  ScheduledController,
  ExecutionContext,
  DurableObjectNamespace,
} from "@cloudflare/workers-types";
import { runDailyCron, runDailyArchiveCron } from "./cron/daily";
import { runMeetingCadenceCron } from "./cron/meeting-cadence";
import { runStaleItemDetector } from "./cron/stale-items";
import { runDormantAccountSweep, type DormantAccountsEnv } from "./cron/dormant-accounts";
import { runWeeklyScoreCron } from "./cron/weekly-score";
import { runNetWorthMilestonesCron } from "./cron/net-worth-milestones";
import { runWrappedCron } from "./cron/wrapped";
import { runNudgeCron, generateSubject, type NudgeEnv, type BudgetStatus } from "./cron/nudge";
import { runWinsCron } from "./cron/wins";
import { runWeeklyDigestCron } from "./cron/weekly-digest";
import { runDailySafeToSpendCron } from "./cron/daily-safe-to-spend";
import { runMonthlyReportCron } from "./cron/monthly-report";
import { runTrialEmailSequence } from "./cron/trial-emails";
import { runWinbackCron, generateDay7Observation, type WinbackEnv } from "./cron/winback";
import { runCoachNurtureCron } from "./cron/coach-nurture";
import { runCoachReengagementCron } from "./cron/coach-reengagement";
import { runActivationDripCron } from "./cron/activation-drip";
import { runCoachOnboardingDripCron } from "./cron/coach-onboarding-drip";
import { runCoachPlanRecoveryCron } from "./cron/coach-plan-recovery";
import { runCoachSeatUtilizationCron } from "./cron/coach-seat-utilization";
import { runRenewalReminderCron } from "./cron/renewal-reminder";
import { runPlusUpsellCron } from "./cron/plus-upsell";
import { runAnnualSwitchCron } from "./cron/annual-switch";
import { runCoachDirectoryNudgeCron } from "./cron/coach-directory-nudge";
import { handleFanoutBatch } from "./fanout";
import { copy as brandCopy } from "@/lib/copy";
import type { FanoutQueueMessage } from "@/schemas/domain/fanout-queue";
import { withSentry } from "@sentry/cloudflare";
import { beforeSend } from "@/lib/sentry-config";
import { jwtVerify, createRemoteJWKSet, type JWTVerifyGetKey } from "jose";
import { logger } from "@/lib/log";
import { writeMetric } from "@/lib/analytics/metric";
import { suppressOutboundMessaging } from "@/lib/prod-guard";
import { resendPlanLimit, EMAIL_PLAN_STOP_FRACTION } from "@/lib/email/plan-limit";
import { sendViaCloudflare, isCfRecipientSuppressed } from "@/lib/email/cloudflare-send";
import { getEmailSuppression } from "@/lib/email/bounce-suppression";
import { bumpOpsCounter } from "@/lib/ops-counters";
import { extractPdfTextLines } from "./pdf-text";

const log = logger.child({ module: "queue-consumer" });

export { NotificationHub } from "./notification-hub";
export { AccountDeletionWorkflow } from "./workflows/account-deletion";
export { PlaidOnboardingWorkflow } from "./workflows/plaid-onboarding";

interface ConsumerEnv {
  DB_CORE: D1Database;
  DB_LEDGER: D1Database;
  DB_AUDIT: D1Database;
  DB_SESSIONS: D1Database;
  DB_NOTIFS: D1Database;
  DB_CACHE: D1Database;
  FMP_API_KEY?: string;
  KV_CACHE: KVNamespace;
  /** Private artifacts bucket (receipts, reports, archives) — bound in
   *  wrangler.consumer.jsonc; optional so a mis-provisioned env degrades
   *  to a 500 on the internal endpoints instead of a type lie. */
  R2_PRIVATE?: R2Bucket;
  PLAID_QUEUE: Queue<unknown>;
  BILLING_QUEUE: Queue<unknown>;
  EMAIL_QUEUE: Queue<unknown>;
  FANOUT_QUEUE: Queue<unknown>;
  SYNC_TRIGGER_QUEUE?: Queue<unknown>;
  R2: R2Bucket;
  AI: Ai;
  VECTORIZE: VectorizeIndex;
  NOTIFICATION_HUB: DurableObjectNamespace;
  /** Cloudflare Email Sending (`send_email` in wrangler.consumer.jsonc).
   *  Carries MARKETING_TYPES digests (KV-idempotent, Resend fallback) and the
   *  admin-alert senders. Optional — absent binding degrades to Resend-only. */
  EMAIL_SEND?: import("@/lib/email/cloudflare-send").CloudflareEmailSender;
  // Vars
  CLOUDFLARE_ACCOUNT_ID: string;
  DB_CORE_ID: string;
  DB_LEDGER_ID: string;
  DB_AUDIT_ID: string;
  DB_SESSIONS_ID: string;
  DB_NOTIFS_ID: string;
  DB_CACHE_ID: string;
  // Secrets
  PLAID_CLIENT_ID: string;
  PLAID_SECRET: string;
  PLAID_ENV: string;
  PLAID_WEBHOOK_SECRET: string;
  DATA_ENCRYPTION_KEY: string;
  RESEND_API_KEY: string;
  /** Svix signing secret for /api/webhooks/resend. When set, the Resend webhook
   *  is the SINGLE source of truth for email_send_counters (it bumps once per
   *  `email.sent` delivery for the whole Resend account, INCLUDING these
   *  consumer sends), so bumpEmailCounter must skip its local increment to
   *  avoid double-counting — mirrors trackEmailSend in lib/email.ts. Must be
   *  provisioned on the consumer worker (wrangler secret put, both envs). */
  RESEND_WEBHOOK_SECRET?: string;
  /** Optional from-address for marketing/lifecycle mail, sent from the
   *  dedicated marketing subdomain once verified (e.g. "Compound
   *  <hello@news.makeitcompound.com>"). Falls back to the root domain. */
  RESEND_MARKETING_FROM?: string;
  /** Booking link rendered into coach-nurture email 5 (mirrors the main
   *  worker's var). Optional — falls back to the /coaches marketing page. */
  NEXT_PUBLIC_CALENDLY_URL?: string;
  CLOUDFLARE_API_TOKEN?: string;
  ADMIN_ALERT_EMAIL?: string;
  SUPABASE_JWT_SECRET: string;
  SUPABASE_SERVICE_ROLE_KEY: string;
  NEXT_PUBLIC_SUPABASE_URL: string;
  JOBS_TRIGGER_SECRET: string;

  // Web Push (VAPID). Public key is also exposed to the browser via the main
  // worker's /api/push/vapid. Private key is the raw P-256 scalar (secret).
  // When unset, the web-push fan-out in handleInternalPush is a no-op and the
  // in-app WebSocket bell still works.
  VAPID_PUBLIC_KEY?: string;
  VAPID_PRIVATE_KEY?: string;
  VAPID_SUBJECT?: string;

  // Sentry — public DSN is safe to ship as a var, but it's read here so the
  // withSentry wrapper at the bottom of this file can configure error
  // forwarding per-environment. Empty string disables Sentry entirely.
  NEXT_PUBLIC_SENTRY_DSN?: string;
  ENVIRONMENT?: "production" | "dev" | "preview";

  // Analytics Engine — same binding as the main worker so consumer-fired
  // metrics (sync outcomes, email throughput, cron runs) join the same
  // dataset as main-worker product events.
  ANALYTICS?: import("@cloudflare/workers-types").AnalyticsEngineDataset;

  // Service binding to the main worker — used by the reconciliation cron
  // to invoke /api/jobs/reconcile. Optional so a deploy without the binding
  // configured falls through with a warning rather than crashing.
  MAIN_APP?: Fetcher;
}

// ── Message shapes ───────────────────────────────────────────────────────────

type PlaidQueueMessage =
  | {
      kind: "webhook";
      webhookType: string;
      webhookCode: string;
      itemId: string;
      webhookEventId?: string;
      receivedAt: string;
    }
  | {
      kind: "initial_link";
      itemId: string;
      userId: string;
      receivedAt: string;
    }
  // Vectorize re-index after a budget-method change/restore (Gap 11) —
  // enqueued by lib/budget-methods/reindex.ts; self-re-enqueues per batch.
  | import("@/lib/budget-methods/reindex").VectorizeReindexMessage
  // Legacy shape (no `kind` discriminant) — older /api/plaid/webhook
  // payloads still in flight at cutover. Treated as kind="webhook".
  | {
      webhookType: string;
      webhookCode: string;
      itemId: string;
      webhookEventId?: string;
      receivedAt: string;
    };

interface BillingQueueMessage {
  eventId: string;
  eventType: string;
  rawPayload: string;
  receivedAt: string;
}

type EmailQueueMessage =
  // `reason` selects the copy branch (2026-07-22): the entitlement reaper's
  // warn is a lapsed-subscription notice (resubscribe to keep banks), while
  // the stale-items / dormant-accounts sweeps keep the original "reconnect"
  // framing. Optional so an in-flight legacy message renders the old copy.
  | { type: "bank_disconnect_warning"; userId: string; email: string; daysUntilDisconnect: number; reason?: "entitlement_lapsed" | "inactive" | "dormant_reauth" }
  | { type: "bank_disconnected_inactive"; userId: string; email: string }
  | { type: "reengage"; userId: string; email: string }
  // Sent by the recurring crons (lib/workers/cron/*.ts). The AI subject call
  // moved to RENDER time (2026-07-16 Workers-AI cost fix, see renderEmail's
  // `mid_month_nudge` case) — a suppressed recipient no longer costs a
  // discarded model call. Two shapes co-exist during a deploy window:
  //   • Legacy (pre-2026-07-16 in-flight messages): carries a pre-generated
  //     `subject` — rendered as-is, never regenerated.
  //   • Current: carries the inputs generateSubject needs instead of a
  //     subject — `status` is nudge.ts's BudgetStatus, `aiOk` is whether the
  //     recipient is eligible for AI personalization (recently active + not
  //     AI-opted-out, computed by the producer).
  | { type: "mid_month_nudge"; userId: string; subject: string; body: string; unsubToken: string }
  | { type: "mid_month_nudge"; userId: string; firstName: string; status: BudgetStatus; aiOk: boolean; body: string; unsubToken: string }
  // `referralCode` (optional, both types): the sender's referral share code,
  // resolved best-effort by the producing cron (getReferralCodeForEmail —
  // eligible users only). Present → render the referral nudge block; absent
  // (ineligible / lookup error / older in-flight message) → email unchanged.
  | { type: "win_of_week"; userId: string; firstName: string; subject: string; winTitle: string; winNarrative: string; unsubToken: string; referralCode?: string }
  | { type: "monthly_report"; userId: string; firstName: string; subject: string; report: unknown; month: string; unsubToken: string; referralCode?: string }
  | { type: "trial_email"; userId: string; firstName: string; subject: string; stage: "day_4" | "day_6" | "day_7" }
  // Post-cancellation re-engagement sequence (src/workers/cron/winback.ts).
  // `observation` is the day-7 AI-personalized line (one positive fact about
  // the saved budget); absent = render the generic fallback copy.
  // `pendingObservation` (2026-07-16 Workers-AI cost fix): the day-7 model
  // call moved to RENDER time — when true, renderEmail's `winback` case
  // calls generateDay7Observation itself (after the send-time suppression
  // gates); legacy in-flight messages never set this and already carry the
  // final `observation` (or omit it — thin data / AI-opted-out).
  | { type: "winback"; userId: string; firstName: string; subject: string; stage: "day_1" | "day_7" | "day_30"; observation?: string; pendingObservation?: boolean }
  // Sent by the billing webhook when a coach's subscription actually ends —
  // one per active client. Deliberately reason-free.
  | { type: "coach_cancelled_client_notice"; userId: string; coachName: string }
  // Client-subscription lifecycle notices to the COACH (userId = coach id;
  // lib/billing/cancellation-lifecycle.ts). First name only, no reason.
  | { type: "client_cancelled"; userId: string; clientName: string }
  | { type: "client_reactivated"; userId: string; clientName: string }
  // Household-owner subscription lifecycle notices to MEMBERS (userId =
  // member id). Access itself is revoked/restored by gateForApp bundling —
  // these only explain what happened.
  | { type: "household_owner_cancelled"; userId: string; ownerName: string }
  | { type: "household_access_restored"; userId: string; ownerName: string }
  // Household-invite expiry reminder (daily cron, growth WS-7). Carries the
  // invitee's email (they have no account → no userId) + the ROTATED raw
  // token — the DB keeps only the hash, so the reminder mints a fresh link
  // that supersedes the original email's.
  | { type: "household_invite_reminder"; email: string; ownerName: string; token: string; expiresAt: string }
  // Onboarding-abandonment nudge (daily cron, growth WS-5) — setup started
  // but incomplete 24–48h later. Transactional; CTA = /app (the middleware
  // onboarding gate resumes the wizard from there).
  | { type: "onboarding_nudge"; userId: string; firstName: string }
  // Compound Wrapped year-in-review (late-December cron, growth WS-14).
  // Gated on email_wins_enabled at enqueue; carries the wins unsub channel.
  | { type: "wrapped"; userId: string; firstName: string; year: number; unsubToken: string }
  // Annual-renewal reminder (Terms §10b ARL compliance) — transactional, no
  // unsubscribe header by design.
  | { type: "renewal_reminder"; userId: string; firstName: string; renewsAt: string; amountUsd: number }
  // Billing lifecycle — routed through the queue (vs. inline fire-and-forget)
  // so a Resend outage doesn't permanently lose dunning / cancellation mail.
  // The consumer fetches the recipient email via Supabase admin API at send
  // time so no PII travels through the queue payload.
  | { type: "payment_failed"; userId: string }
  | { type: "subscription_cancelled"; userId: string }
  | { type: "subscription_renewed"; userId: string }
  // A coach's personal consumer sub was auto-cancelled because their coach plan
  // bundles the app; `refundedCents` (>0 when a prorated refund was issued) is
  // rendered in the copy. userId = coach id.
  | { type: "subscription_superseded"; userId: string; refundedCents: number;
      /** False when the webhook's cancelImmediately threw after the refund —
       *  the personal sub may still be live at Paddle (manual reconciliation).
       *  Optional so in-flight messages from an older main worker (deploy
       *  skew) default to the success copy. */
      cancelSucceeded?: boolean }
  // trialEndsAt + timezone carried from the webhook because the consumer
  // can't re-derive them (timezone from profiles, trialEndsAt from the event).
  | { type: "trial_ending"; userId: string; trialEndsAt: string | null; timezone: string }
  // Coach-lead nurture drip (src/workers/cron/coach-nurture.ts). The
  // recipient is a LEAD, not a user — the message carries the email plus the
  // row's stored unsubscribe token (48-hex, /unsubscribe?channel=coach_nurture).
  // Resend-only marketing mail: inherits bounce suppression + the daily cap
  // via LEAD_MARKETING_TYPES but is deliberately NOT in MARKETING_TYPES, so
  // it never routes through the Cloudflare Email Sending split.
  | { type: "coach_nurture"; email: string; firstName?: string; step: number; unsubToken: string }
  // Coach re-engagement drip (src/workers/cron/coach-reengagement.ts,
  // Track A2): applied at /coaches/apply, never picked a paid plan
  // (day 3/10/21). The recipient IS a user, but the message carries the
  // enrollment row's stored 48-hex unsubscribe token
  // (/unsubscribe?channel=coach_reengagement) like coach_nurture — the
  // channel opt-out is permanent and independent of profiles. Resend-only
  // marketing mail via LEAD_MARKETING_TYPES (bounce suppression + daily
  // cap), deliberately NOT in MARKETING_TYPES (never the Cloudflare split;
  // personal reply-to sender, low volume).
  | { type: "coach_reengagement"; email: string; firstName?: string; step: number; unsubToken: string }
  // New-signup activation drip (src/workers/cron/activation-drip.ts) — day
  // 1/3/7 nudges to consumers who haven't connected a bank + finished
  // onboarding. Resend-only user drip mail (USER_DRIP_TYPES): marketing
  // safeguards + the profiles product_updates unsub footer, deliberately NOT
  // in MARKETING_TYPES (never the Cloudflare split — day 7 is a founder note
  // with a personal reply_to). Bodies in lib/email/templates/activation-drip.ts.
  | { type: "activation_nudge"; userId: string; firstName: string; step: "day_1" | "day_3" | "day_7" }
  // Coach-funnel flows (B2B mail to COACHES — src/workers/cron/
  // coach-onboarding-drip.ts / coach-plan-recovery.ts /
  // coach-seat-utilization.ts). Resend-only user drip mail (USER_DRIP_TYPES):
  // marketing safeguards + the profiles product_updates unsub footer,
  // deliberately NOT in MARKETING_TYPES (never the Cloudflare split — the
  // onboarding day 7 is a founder note with a personal reply_to). Bodies in
  // lib/email/templates/coach-funnel.ts. `plan` is the coach_subscriptions
  // plan key ("starter"|"growth"|"pro") — typed as string so an unknown
  // future plan renders the generic copy instead of failing the message.
  | { type: "coach_onboarding"; userId: string; firstName: string; step: "day_1" | "day_3" | "day_7"; plan: string }
  | { type: "coach_plan_recovery"; userId: string; firstName: string }
  | { type: "coach_seat_utilization"; userId: string; firstName: string; unusedSeats: number; plan: string }
  // Consumer revenue/lifecycle flows (src/workers/cron/plus-upsell.ts /
  // annual-switch.ts / coach-directory-nudge.ts). Resend-only user drip mail
  // (USER_DRIP_TYPES): marketing safeguards + the profiles product_updates
  // unsub footer, deliberately NOT in MARKETING_TYPES (never the Cloudflare
  // split). `angle` is the Plus-demand signal the producer detected
  // ("investments"|"property") — typed string so an unknown future angle
  // renders nothing (email_no_body) instead of failing the message; `tier`
  // is the subscriptions plan_tier ("base"|"plus"), same skew rule. Bodies
  // in lib/email/templates/{plus-upsell,annual-switch,coach-directory-nudge}.ts.
  | { type: "plus_upsell"; userId: string; firstName: string; angle: string }
  | { type: "annual_switch"; userId: string; firstName: string; tier: string }
  | { type: "coach_directory_nudge"; userId: string; firstName: string };

// Wake-signal payload emitted by lib/queue/sync-queue.enqueueSync. The
// handler doesn't actually need to read the fields — one call to
// /api/jobs/process drains everything pending in the D1 table — but we
// type them so the wire format is documented.
interface SyncTriggerQueueMessage {
  jobId: string;
  plaidItemId: string;
}

// ── Helpers ──────────────────────────────────────────────────────────────────

/**
 * Await `work` so that any logger.warn/error calls emitted inside the cron
 * task are captured before the isolate can terminate.
 *
 * Why this is needed: the `scheduled` handler returns immediately after
 * `ctx.waitUntil(work)`. `withSentry`'s `wrapScheduledHandler` already adds
 * `flushAndDispose(client)` to `waitUntil` in its own `finally` block, which
 * correctly waits for this promise to complete (via `_flushLock`) before
 * flushing events. We must NOT call `Sentry.flush()` here — doing so creates
 * a deadlock:
 *   withSentryFlush waits for Sentry.flush
 *   → client.flush waits for _flushLock.finalize() (pending > 0)
 *   → _flushLock.finalize() waits for withSentryFlush to complete
 *   → deadlock, worker is killed, outcome: "exception"
 */
async function withSentryFlush(work: Promise<unknown>): Promise<void> {
  // Must NOT rethrow — doing so creates a deadlock with withSentry's own
  // flush logic (see comment above). Log errors so they reach Sentry via
  // log.error's captureException path before we swallow them.
  await work.catch((err) => {
    log.error("cron_unhandled_error", { err });
  });
}

// ── Top-level worker ─────────────────────────────────────────────────────────

const consumerWorker = {
  /**
   * HTTP entry — two surfaces:
   *
   *   GET  /ws/notify?token=<jwt> — browser WebSocket upgrade. JWT signed by
   *                                 SUPABASE_JWT_SECRET; `sub` is the userId.
   *                                 Routes the socket into NotificationHub
   *                                 keyed by idFromName(userId).
   *
   *   POST /__notify-internal     — server-side push from the main app's
   *                                 lib/notifications.ts. Authenticated with
   *                                 the same shared secret as the cron jobs
   *                                 (JOBS_TRIGGER_SECRET). Body:
   *                                 { userId, notification }.
   */
  async fetch(request: Request, env: ConsumerEnv, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);

    if (request.method === "GET" && url.pathname === "/ws/notify") {
      return handleWsUpgrade(request, env, url);
    }
    if (request.method === "POST" && url.pathname === "/__notify-internal") {
      return handleInternalPush(request, env, ctx);
    }
    if (request.method === "POST" && url.pathname === "/__extract-pdf-text") {
      return handleExtractPdfText(request, env);
    }
    if (request.method === "POST" && url.pathname === "/__run-receipt-extract") {
      return handleRunReceiptExtract(request, env);
    }
    if (request.method === "POST" && url.pathname === "/__sentry-forward") {
      return handleSentryForward(request, env);
    }
    return new Response("not found", { status: 404 });
  },

  /**
   * Cloudflare Queues calls `queue` once per batch. The queue name on the
   * batch tells us which consumer to dispatch to.
   */
  async queue(
    batch: MessageBatch<unknown>,
    env: ConsumerEnv,
  ): Promise<void> {
    // Dev queues carry a `-dev` suffix (compound-plaid-queue-dev, …) —
    // strip it once so every case matches both environments.
    switch (batch.queue.replace(/-dev$/, "")) {
      case "compound-plaid-queue":
        await handlePlaidBatch(batch as MessageBatch<PlaidQueueMessage>, env);
        return;
      case "compound-billing-queue":
        await handleBillingBatch(batch as MessageBatch<BillingQueueMessage>, env);
        return;
      case "compound-email-queue":
        await handleEmailBatch(batch as MessageBatch<EmailQueueMessage>, env);
        return;
      case "compound-fanout-queue":
        await handleFanoutBatch(batch as MessageBatch<FanoutQueueMessage>, env);
        return;
      case "compound-sync-trigger-queue":
        await handleSyncTriggerBatch(batch as MessageBatch<SyncTriggerQueueMessage>, env);
        return;
      case "compound-dlq":
        await handleDeadLetterBatch(batch, env);
        return;
      default:
        // Unknown queue name — ack everything so we don't dead-letter
        // messages from a typo in wrangler config.
        for (const m of batch.messages) m.ack();
        log.error("unknown_queue", { queue: batch.queue });
    }
  },

  /**
   * Scheduled handler — fires on cron triggers from wrangler.consumer.jsonc.
   * Cloudflare passes the cron expression in `controller.cron` so we can
   * dispatch by which trigger fired.
   *
   *   "0 2 * * *"   → daily 02:00 UTC — D1 size / retention sweeps / cost +
   *                   integrity checks / Vectorize quota / fan-out (runDailyCron)
   *   "30 2 * * *"  → daily 02:30 UTC — R2 cold-archive sweep (runDailyArchiveCron),
   *                   split out of 02:00 so the four archivers get their own
   *                   subrequest budget (2026-07-10 perf audit)
   *   "0 9 * * *"   → daily 09:00 UTC dispatcher — per-weekday + per-month-day
   *                   jobs (trial emails, winback, stale-Plaid-Item detector, …)
   *
   * Hourly + sub-hourly triggers are handled in the switch below; the
   * authoritative trigger list is wrangler.consumer.jsonc "triggers.crons".
   */
  async scheduled(
    controller: ScheduledController,
    env: ConsumerEnv,
    ctx: ExecutionContext,
  ): Promise<void> {
    switch (controller.cron) {
      case "0 2 * * *":
        ctx.waitUntil(withSentryFlush(runDailyCron(env)));
        return;
      case "30 2 * * *":
        // R2 cold-archive sweep — split out of runDailyCron 2026-07-10 (perf
        // audit) so the four archivers get their own subrequest budget
        // instead of sharing the 02:00 invocation with ~16 unrelated tasks.
        // See src/workers/cron/daily.ts's file header.
        ctx.waitUntil(withSentryFlush(runDailyArchiveCron(env)));
        return;
      case "0 9 * * *": {
        // Daily 09:00 UTC dispatcher — fans out to per-weekday + per-
        // month-day jobs that used to have their own cron triggers.
        // Collapsed because every new feature was adding a cron entry;
        // funnelling them through one slot keeps wrangler.consumer
        // honest. Trade-off: every weekly job now fires at 09:00 UTC
        // instead of its own custom hour. None of those hours were
        // load-bearing — detectors + emails are fine at the same slot.
        //
        // Adding new daily/weekly/monthly work? Extend the switch below.
        // Do NOT add a new cron entry to wrangler.consumer.jsonc.
        //
        // ScheduledController.scheduledTime is the trigger time in ms;
        // we read day-of-week + day-of-month from that, not from
        // new Date(), so a slightly-late firing still maps to the
        // intended calendar day.
        const fireDate   = new Date(controller.scheduledTime);
        const dayOfWeek  = fireDate.getUTCDay();
        const dayOfMonth = fireDate.getUTCDate();

        const jobs: Promise<unknown>[] = [
          runTrialEmailSequence(env),                  // every day
          runWinbackCron(env),                         // every day — 7d/30d post-cancel
          runRenewalReminderCron(env),                 // every day — annual renewal T-30d (Terms §10b)
          runDailySafeToSpendCron(env),                // every day — Safe-to-Spend engagement push
          runCoachNurtureCron(env),                    // every day — coach-lead nurture drip (day 0/3/7/14/21)
          runCoachReengagementCron(env),               // every day — applied-but-no-plan coach re-engagement (day 3/10/21, Track A2)
          runActivationDripCron(env),                  // every day — new-signup activation drip (day 1/3/7)
          runCoachOnboardingDripCron(env),             // every day — new-coach onboarding drip (day 1/3/7 post-sub)
          runCoachPlanRecoveryCron(env),               // every day — approved-but-never-subscribed coaches (+3d, once ever)
        ];
        if (dayOfMonth === 1) {
          jobs.push(runMonthlyReportCron(env));
          jobs.push(runCoachSeatUtilizationCron(env)); // monthly — unused sponsored-seat nudge (once/month)
        }
        // Days 2/3 (not 1): these are marketing sends to CONSUMERS, and the
        // day-1 monthly_report already lands in the same inboxes — stacking
        // them would burn the per-recipient MARKETING_DAILY_CAP (3/day) and
        // risk dropping whichever arrives last.
        if (dayOfMonth === 2) {
          jobs.push(runAnnualSwitchCron(env));         // monthly — monthly→annual switch nudge (once ever/user)
        }
        if (dayOfMonth === 3) {
          jobs.push(runCoachDirectoryNudgeCron(env));  // monthly — struggling-user coach-directory nudge (≤1 per 6mo/user)
        }
        // Compound Wrapped (WS-14): late-December year-in-review. Daily
        // attempts Dec 26–31 — the per-user once-ever `wrapped-<year>` dedupe
        // turns repeats into free retries for anyone missed earlier.
        if (fireDate.getUTCMonth() === 11 && fireDate.getUTCDate() >= 26) {
          jobs.push(
            runWrappedCron(env as unknown as Parameters<typeof runWrappedCron>[0]),
          );
        }
        if (dayOfWeek === 0) {                         // Sunday
          jobs.push(runWeeklyDigestCron(env));         // "your week with money"
        } else if (dayOfWeek === 1) {                  // Monday
          jobs.push(runStaleItemDetector(env));
          jobs.push(runWeeklyScoreCron(env));
          // Off-screen net-worth ladder crossings (WS-4) — bell + push,
          // once-ever per rung; the dashboard banner stays the on-screen half.
          jobs.push(runNetWorthMilestonesCron(env as unknown as Parameters<typeof runNetWorthMilestonesCron>[0]));
          // Dormant broken-connection sweep (needs_reauth > 90d on active subs).
          // Detect-only unless PLAID_DORMANT_PRUNE_ENABLED='true'; the revoke
          // stays admin-confirmed via /admin/orphaned-items.
          jobs.push(runDormantAccountSweep(env as unknown as DormantAccountsEnv));
        } else if (dayOfWeek === 2) {                  // Tuesday
          // Base→Plus upsell — weekly re-scan of the Plus-demand signals;
          // once-ever-per-user dedup lives in the cron.
          jobs.push(runPlusUpsellCron(env));
        } else if (dayOfWeek === 3) {                  // Wednesday
          jobs.push(runNudgeCron(env));
        } else if (dayOfWeek === 5) {                  // Friday
          jobs.push(runWinsCron(env));
        }
        // Promise.allSettled so one failing job doesn't abort the rest.
        // ctx.waitUntil keeps the worker alive until everything resolves.
        // Log each rejection so failures are visible in Sentry/tail.
        ctx.waitUntil(withSentryFlush(
          Promise.allSettled(jobs).then((results) => {
            for (const r of results) {
              if (r.status === "rejected") {
                log.error("cron_job_failed", { err: r.reason });
              }
            }
          }),
        ));

        // Monthly (1st) — re-estimate auto-sync property home values. Runs on
        // the MAIN worker (lib/home-value reads process.env / the OpenNext
        // context, unavailable here) via the service binding; no-op when
        // HOME_VALUE_ENABLED is off. Same pattern as reap-entitlements below.
        if (dayOfMonth === 1) {
          ctx.waitUntil(withSentryFlush((async () => {
            if (!env.MAIN_APP || !env.JOBS_TRIGGER_SECRET) {
              log.warn("home_value_refresh_skipped", { reason: "missing MAIN_APP or JOBS_TRIGGER_SECRET" });
              return;
            }
            const res = await env.MAIN_APP.fetch("https://make-it-compound/api/jobs/home-value-refresh", {
              method:  "POST",
              headers: { Authorization: `Bearer ${env.JOBS_TRIGGER_SECRET}` },
            });
            if (!res.ok) {
              log.error("home_value_refresh_failed", { status: res.status, body: await res.text() });
            }
          })()));
        }

        // Daily — revoke Plaid Items for entitlement-lapsed users (cancelled/
        // past_due/paused past grace, or expired trial) so we stop paying Plaid
        // per-account for users who can't reach the app. Runs on the MAIN
        // worker (revokeAllUserPlaidItems needs getEnvAsync); we invoke it over
        // the service binding, same pattern as hard-delete/reconcile below.
        ctx.waitUntil(withSentryFlush((async () => {
          if (!env.MAIN_APP || !env.JOBS_TRIGGER_SECRET) {
            log.warn("reap_entitlements_skipped", { reason: "missing MAIN_APP or JOBS_TRIGGER_SECRET" });
            return;
          }
          const res = await env.MAIN_APP.fetch("https://make-it-compound/api/jobs/reap-entitlements", {
            method:  "POST",
            headers: { Authorization: `Bearer ${env.JOBS_TRIGGER_SECRET}` },
          });
          if (!res.ok) {
            log.error("reap_entitlements_failed", { status: res.status, body: await res.text() });
          }
        })()));

        // Daily — reconcile each active coach's provider seat-overage quantity
        // with their actual seat count in D1. Closes the gap where a revoke's
        // best-effort provider sync fails and the quantity stays inflated until
        // the next mutation. syncSeatOverage needs getEnvAsync so it runs via
        // the MAIN_APP service binding.
        ctx.waitUntil(withSentryFlush((async () => {
          if (!env.MAIN_APP || !env.JOBS_TRIGGER_SECRET) {
            log.warn("reconcile_seats_skipped", { reason: "missing MAIN_APP or JOBS_TRIGGER_SECRET" });
            return;
          }
          const res = await env.MAIN_APP.fetch("https://make-it-compound/api/jobs/reconcile-seats", {
            method:  "POST",
            headers: { Authorization: `Bearer ${env.JOBS_TRIGGER_SECRET}` },
          });
          if (!res.ok) {
            log.error("reconcile_seats_failed", { status: res.status, body: await res.text() });
          }
        })()));

        // Daily — generate coach recurring-retainer invoices (v1 track-only):
        // for each active (coach, client, recurring service) series that's due
        // an interval, clone the next `sent` invoice + fire the reminder. Runs
        // on the MAIN worker (the generator uses getEnvAsync + notify/email);
        // idempotent by construction. Same service-binding pattern as above.
        ctx.waitUntil(withSentryFlush((async () => {
          if (!env.MAIN_APP || !env.JOBS_TRIGGER_SECRET) {
            log.warn("recurring_invoices_skipped", { reason: "missing MAIN_APP or JOBS_TRIGGER_SECRET" });
            return;
          }
          const res = await env.MAIN_APP.fetch("https://make-it-compound/api/jobs/recurring-invoices", {
            method:  "POST",
            headers: { Authorization: `Bearer ${env.JOBS_TRIGGER_SECRET}` },
          });
          if (!res.ok) {
            log.error("recurring_invoices_failed", { status: res.status, body: await res.text() });
          }
        })()));
        return;
      }
      case "*/5 * * * *":
        // Drain the data_exports queue. processNextExport depends on
        // OpenNext's getEnvAsync (Next.js context) so we call the main
        // worker's /api/jobs/process-exports route via service binding,
        // same pattern as reconcile below.
        ctx.waitUntil(withSentryFlush((async () => {
          if (!env.MAIN_APP || !env.JOBS_TRIGGER_SECRET) {
            log.warn("process_exports_skipped", { reason: "missing MAIN_APP or JOBS_TRIGGER_SECRET" });
            return;
          }
          const res = await env.MAIN_APP.fetch("https://make-it-compound/api/jobs/process-exports", {
            method:  "POST",
            headers: { Authorization: `Bearer ${env.JOBS_TRIGGER_SECRET}` },
          });
          if (!res.ok) {
            const body = await res.text();
            // The route answers 503 code "transient" for a self-healing D1
            // blip (the drain re-runs in 5 min) — warn, don't page Sentry.
            if (res.status === 503 && body.includes('"transient"')) {
              log.warn("process_exports_transient", { status: res.status, body });
            } else {
              log.error("process_exports_failed", { status: res.status, body });
            }
          }
        })()));
        return;
      // "*/2 * * * *" retired — wake signal now flows through
      // compound-sync-trigger-queue. See handleSyncTriggerBatch + the
      // CLAUDE.md note. The */30 reconcile cron remains as the backstop.
      case "0 * * * *":
        // Hourly — fires the pre-session brief email for any (coach, client)
        // whose next_session_at is in the next 24 hours and hasn't been
        // briefed yet. Hourly granularity keeps the brief landing within ~1h
        // of the 24h mark instead of "sometime in the day after 02:00 UTC".
        ctx.waitUntil(withSentryFlush(runMeetingCadenceCron(env)));
        // Hourly — drain accounts whose 7-day deletion grace window has
        // expired. findDueDeletions + WORKFLOW_ACCOUNT_DELETION.create depend
        // on OpenNext's getEnvAsync (Next.js context), so we call the main
        // worker's /api/jobs/hard-delete route via service binding — same
        // pattern as reconcile/process-exports below. Hourly matches the
        // route's suggested cadence; grace granularity is the cron interval.
        ctx.waitUntil(withSentryFlush((async () => {
          if (!env.MAIN_APP || !env.JOBS_TRIGGER_SECRET) {
            log.warn("hard_delete_skipped", { reason: "missing MAIN_APP or JOBS_TRIGGER_SECRET" });
            return;
          }
          const res = await env.MAIN_APP.fetch("https://make-it-compound/api/jobs/hard-delete", {
            method:  "POST",
            headers: { Authorization: `Bearer ${env.JOBS_TRIGGER_SECRET}` },
          });
          if (!res.ok) {
            log.error("hard_delete_failed", { status: res.status, body: await res.text() });
          }
        })()));
        return;
      case "*/30 * * * *":
        // Self-healing for the webhook-driven Plaid pipeline — see
        // lib/queue/reconciliation.ts for the three failure modes covered.
        // We call the main worker via service binding because the
        // reconciliation helpers depend on OpenNext's getEnvAsync, which
        // doesn't resolve outside the Next.js worker context.
        ctx.waitUntil(withSentryFlush((async () => {
          if (!env.MAIN_APP || !env.JOBS_TRIGGER_SECRET) {
            log.warn("reconcile_skipped", { reason: "missing MAIN_APP or JOBS_TRIGGER_SECRET" });
            return;
          }
          const res = await env.MAIN_APP.fetch("https://make-it-compound/api/jobs/reconcile", {
            method:  "POST",
            headers: { Authorization: `Bearer ${env.JOBS_TRIGGER_SECRET}` },
          });
          if (!res.ok) {
            log.error("reconcile_failed", { status: res.status, body: await res.text() });
          }
        })()));
        return;
      default:
        log.warn("unknown_cron_pattern", { cron: controller.cron });
    }
  },
};

// Wrap the worker with @sentry/cloudflare so unhandled errors in fetch/
// queue/scheduled handlers get captured automatically AND so calls to
// captureException/captureMessage from lib/log.ts route to the active
// Sentry client inside this Workers runtime. Tagged `worker: "consumer"`
// so Sentry's UI can filter or alert per-worker.
export default withSentry(
  (env: ConsumerEnv) => ({
    dsn:              env.NEXT_PUBLIC_SENTRY_DSN ?? "",
    enabled:         (env.NEXT_PUBLIC_SENTRY_DSN ?? "").length > 0,
    environment:      env.ENVIRONMENT ?? "production",
    tracesSampleRate: 0,
    sendDefaultPii:   false,
    // Logs now reach Sentry via Cloudflare's native OTLP export — no need
    // for the SDK's Sentry.logger.* path.
    enableLogs:       false,
    beforeSend:       beforeSend as never,
    initialScope: {
      tags: { worker: "consumer" },
    },
  }),
  consumerWorker,
);

// ── Plaid queue consumer ─────────────────────────────────────────────────────

async function handlePlaidBatch(
  batch: MessageBatch<PlaidQueueMessage>,
  env: ConsumerEnv,
): Promise<void> {
  for (const message of batch.messages) {
    try {
      await processPlaidWebhook(message.body, env);
      message.ack();
    } catch (err) {
      log.error("plaid_message_failed", { err });
      message.retry();
    }
  }
}

async function processPlaidWebhook(msg: PlaidQueueMessage, env: ConsumerEnv): Promise<void> {
  // Discriminate. New shape: explicit `kind`. Legacy: assume webhook.
  const kind = "kind" in msg ? msg.kind : "webhook";

  // ── vectorize_reindex_user: durable method-change re-index (Gap 11) ──────
  // One batch (≤ 50 rows) per delivery; re-enqueues itself with an advanced
  // cursor until done. A thrown error retries the SAME cursor — replays are
  // idempotent upserts. KV progress key is deleted on completion.
  if (kind === "vectorize_reindex_user") {
    const reindexMsg = msg as import("@/lib/budget-methods/reindex").VectorizeReindexMessage;
    const { processVectorizeReindexBatch } = await import("@/lib/budget-methods/reindex");
    // env shape matches CompoundEnv at runtime for the fields the helper uses
    // (ledger DBs, DB_CORE, AI, VECTORIZE, KV_CACHE) — same cast pattern as
    // the sync + reengage paths below.
    const result = await processVectorizeReindexBatch(
      env as unknown as import("@/lib/db/env").CompoundEnv,
      reindexMsg,
      env.PLAID_QUEUE,
      env.KV_CACHE,
    );
    if (result.done) {
      writeMetric(env, "vectorize_reindex_completed", {
        label1: reindexMsg.reason,
        value:  result.processed,
      });
      log.info("vectorize_reindex_completed", {
        userId: reindexMsg.userId, reason: reindexMsg.reason, processed: result.processed,
      });
    }
    return;
  }

  // ── initial_link: synthetic message from /api/plaid/exchange ─────────────
  if (kind === "initial_link") {
    const { itemId } = msg as Extract<PlaidQueueMessage, { kind: "initial_link" }>;
    const item = await env.DB_CORE
      .prepare("SELECT user_id FROM plaid_items WHERE item_id = ? LIMIT 1")
      .bind(itemId)
      .first<{ user_id: string }>();
    if (!item) {
      await writeAudit(env, null, "plaid_item_not_found", { itemId, kind });
      return;
    }
    await runSyncForItem(itemId, item.user_id, env, kind);
    // Pull recurring streams right after the initial transaction sync so a
    // freshly-linked item shows Plaid-detected subscriptions without waiting
    // for the RECURRING_TRANSACTIONS webhook (which can lag hours/days). The
    // transaction sync above gives Plaid the 180+ days of history it wants.
    // Best-effort — a recurring failure must not fail the whole onboarding.
    try {
      await runRecurringSyncForItem(itemId, item.user_id, env, "initial_link");
    } catch (err) {
      log.error("initial_recurring_sync_failed", { itemId, err });
    }
    // Pull investment holdings on initial link too. We request `investments`
    // as an additional_consented_product (not an initialized `products`
    // entry), so Plaid does NOT initialize the Investments product or fire a
    // HOLDINGS webhook on its own — it only starts once we call
    // /investments/holdings/get the first time. Without this call the product
    // never initializes and account_holdings stays empty forever for every
    // connected investment account (the table-never-populates bug). On a
    // brand-new item the data may not be ready yet (PRODUCT_NOT_READY) —
    // syncInvestmentHoldings returns empty in that case, but the call still
    // initializes the product so the HISTORICAL_UPDATE webhook follows. Gated
    // internally by PLAID_INVESTMENTS_ENABLED; best-effort like recurring.
    try {
      await runHoldingsSyncForItem(itemId, item.user_id, env, "initial_link");
    } catch (err) {
      log.error("initial_holdings_sync_failed", { itemId, err });
    }
    return;
  }

  // ── webhook path ────────────────────────────────────────────────────────
  // TRANSACTIONS → /transactions/sync; HOLDINGS → /investments/holdings/get.
  // Other products would land here too once wired (e.g. INVESTMENTS_TRANSACTIONS
  // would route to a separate sync function — see CLAUDE.md TODO).
  const w = msg as Exclude<PlaidQueueMessage, { kind: "initial_link" } | { kind: "vectorize_reindex_user" }>;
  // The webhook route threads the recorded webhook_events id into every
  // PLAID_QUEUE message (app/api/plaid/webhook/route.ts) precisely so this
  // primary hot-path consumer can resolve the event's status. Without the
  // markPlaidEvent* cascade below the row stays 'received' forever and the
  // */30 reconciliation cron re-enqueues EVERY webhook for a redundant second
  // sync. Both remaining message shapes carry webhookEventId? (undefined for
  // older in-flight messages → the marking is skipped, same as before).
  const webhookEventId = w.webhookEventId;

  const item = await env.DB_CORE
    .prepare("SELECT user_id FROM plaid_items WHERE item_id = ? LIMIT 1")
    .bind(w.itemId)
    .first<{ user_id: string }>();
  if (!item) {
    await writeAudit(env, null, "plaid_item_not_found", { itemId: w.itemId });
    // Orphaned Item — a retry can never succeed. Resolve the event so
    // reconciliation stops re-enqueueing it (mirrors lib/queue/worker.ts's
    // plaid_item_not_found skip, which markEventProcessed's the row).
    if (webhookEventId) {
      await markPlaidEventProcessed(env, webhookEventId).catch((err) =>
        log.warn("plaid_webhook_event_mark_failed", { webhookEventId, stage: "orphan", err }),
      );
    }
    return;
  }

  if (webhookEventId) {
    await markPlaidEventProcessing(env, webhookEventId).catch((err) =>
      log.warn("plaid_webhook_event_mark_failed", { webhookEventId, stage: "processing", err }),
    );
  }
  try {
    if (w.webhookType === "TRANSACTIONS") {
      const interesting = ["SYNC_UPDATES_AVAILABLE", "INITIAL_UPDATE", "HISTORICAL_UPDATE", "DEFAULT_UPDATE"];
      if (interesting.includes(w.webhookCode)) {
        await runSyncForItem(w.itemId, item.user_id, env, w.webhookCode);
      }
    } else if (w.webhookType === "HOLDINGS") {
      if (w.webhookCode === "DEFAULT_UPDATE" || w.webhookCode === "HISTORICAL_UPDATE") {
        await runHoldingsSyncForItem(w.itemId, item.user_id, env, w.webhookCode);
      }
    } else if (w.webhookType === "RECURRING_TRANSACTIONS") {
      if (w.webhookCode === "DEFAULT_UPDATE" || w.webhookCode === "HISTORICAL_UPDATE") {
        await runRecurringSyncForItem(w.itemId, item.user_id, env, w.webhookCode);
      }
    }
    // Success — including a no-op uninteresting code — resolves the event so
    // the reconciliation backstop leaves it alone. Swallow a mark failure: the
    // sync already advanced the cursor, so re-running it (what a throw here
    // would trigger via message.retry) is worse than the rare re-enqueue.
    if (webhookEventId) {
      await markPlaidEventProcessed(env, webhookEventId).catch((err) =>
        log.warn("plaid_webhook_event_mark_failed", { webhookEventId, stage: "processed", err }),
      );
    }
  } catch (err) {
    // Record the failure for the admin review list, then re-throw so
    // handlePlaidBatch retries via the Cloudflare Queue (its own retry/backoff/
    // DLQ owns the actual retry — markEventFailed is bookkeeping only).
    if (webhookEventId) {
      await markPlaidEventFailed(env, webhookEventId, err instanceof Error ? err.message : String(err)).catch((mErr) =>
        log.warn("plaid_webhook_event_mark_failed", { webhookEventId, stage: "failed", err: mErr }),
      );
    }
    throw err;
  }
}

/**
 * Pull lib/plaid/sync into the consumer worker by passing env directly.
 * The same library serves the main worker (via getCloudflareContext
 * fallback) and the consumer worker (via explicit env injection) — single
 * source of truth, no D1 bridge required.
 */
async function runHoldingsSyncForItem(
  plaidItemId:  string,
  userId:       string,
  env:          ConsumerEnv,
  triggerLabel: string,
): Promise<void> {
  const { syncInvestmentHoldings } = await import("@/lib/plaid/investments");
  try {
    const stats = await syncInvestmentHoldings(plaidItemId, env as unknown as Parameters<typeof syncInvestmentHoldings>[1]);
    await writeAudit(env, userId, "plaid_holdings_sync_completed", {
      itemId:  plaidItemId,
      trigger: triggerLabel,
      added:   stats.added,
      updated: stats.updated,
      skipped: stats.skipped,
    });
  } catch (err) {
    const e = err as { message?: string; response?: { status?: number; data?: Record<string, unknown> } };
    const data = e?.response?.data ?? {};
    await writeAudit(env, userId, "plaid_holdings_sync_failed", {
      itemId:       plaidItemId,
      trigger:      triggerLabel,
      error:        e?.message ?? String(err),
      httpStatus:   e?.response?.status ?? null,
      errorCode:    (data.error_code    as string | undefined) ?? null,
      errorType:    (data.error_type    as string | undefined) ?? null,
      errorMessage: (data.error_message as string | undefined) ?? null,
      requestId:    (data.request_id    as string | undefined) ?? null,
    });
    throw err;
  }
}

async function runRecurringSyncForItem(
  plaidItemId:  string,
  userId:       string,
  env:          ConsumerEnv,
  triggerLabel: string,
): Promise<void> {
  const { syncRecurringStreams } = await import("@/lib/plaid/recurring");
  try {
    const stats = await syncRecurringStreams(plaidItemId, env as unknown as Parameters<typeof syncRecurringStreams>[1]);
    await writeAudit(env, userId, "plaid_recurring_sync_completed", {
      itemId:     plaidItemId,
      trigger:    triggerLabel,
      upserted:   stats.upserted,
      tombstoned: stats.tombstoned,
    });
  } catch (err) {
    const e = err as { message?: string; response?: { status?: number; data?: Record<string, unknown> } };
    const data = e?.response?.data ?? {};
    await writeAudit(env, userId, "plaid_recurring_sync_failed", {
      itemId:       plaidItemId,
      trigger:      triggerLabel,
      error:        e?.message ?? String(err),
      httpStatus:   e?.response?.status ?? null,
      errorCode:    (data.error_code    as string | undefined) ?? null,
      errorType:    (data.error_type    as string | undefined) ?? null,
      errorMessage: (data.error_message as string | undefined) ?? null,
      requestId:    (data.request_id    as string | undefined) ?? null,
    });
    throw err;
  }
}

async function runSyncForItem(
  plaidItemId: string,
  userId:      string,
  env:         ConsumerEnv,
  triggerLabel: string,
): Promise<void> {
  const { incrementalSync } = await import("@/lib/plaid/sync");
  // The `env` shape the consumer holds is a subset of CompoundEnv — every
  // binding the sync code uses (DB_CORE, DB_LEDGER, AI, VECTORIZE,
  // KV_CACHE, R2, ...) is present. Cast is safe.
  try {
    const stats = await incrementalSync(plaidItemId, env as unknown as Parameters<typeof incrementalSync>[1]);
    await writeAudit(env, userId, "plaid_sync_completed", {
      itemId: plaidItemId,
      trigger: triggerLabel,
      added: stats.added,
      modified: stats.modified,
      removed: stats.removed,
    });
  } catch (err) {
    // Plaid SDK errors are AxiosError instances whose `.response.data` carries
    // the structured Plaid payload (error_code, error_message, error_type,
    // request_id). Capturing just `err.message` lost everything past the
    // HTTP status — auditing said "Request failed with status code 400" and
    // we had no idea WHY. Pull the structured fields when available.
    const e = err as { message?: string; response?: { status?: number; data?: Record<string, unknown> } };
    const data = e?.response?.data ?? {};
    await writeAudit(env, userId, "plaid_sync_failed", {
      itemId:        plaidItemId,
      trigger:       triggerLabel,
      error:         e?.message ?? String(err),
      httpStatus:    e?.response?.status ?? null,
      errorCode:     (data.error_code    as string | undefined) ?? null,
      errorType:     (data.error_type    as string | undefined) ?? null,
      errorMessage:  (data.error_message as string | undefined) ?? null,
      displayMessage:(data.display_message as string | undefined) ?? null,
      requestId:     (data.request_id    as string | undefined) ?? null,
    });
    throw err;
  }
}

// ── webhook_events lifecycle (PLAID_QUEUE hot path) ──────────────────────────
//
// The shared helpers in lib/queue/webhook-events.ts resolve `env` via
// getCloudflareContext, which is unavailable on this raw consumer worker (every
// consumer DB op takes env explicitly — see the file header). These run the
// SAME UPDATEs against env.DB_AUDIT so the PRIMARY webhook path can mark its
// event processed/failed in place, exactly like lib/queue/worker.ts does on the
// reconciliation path. Without them a row stays 'received' after a successful
// hot-path sync and the */30 reconciliation cron re-enqueues EVERY webhook for
// a redundant second sync. Keep the SQL in sync with lib/queue/webhook-events.ts.

async function markPlaidEventProcessing(env: ConsumerEnv, eventId: string): Promise<void> {
  await env.DB_AUDIT
    .prepare(`UPDATE webhook_events SET status = 'processing', last_attempt_at = ? WHERE id = ?`)
    .bind(new Date().toISOString(), eventId)
    .run();
}

async function markPlaidEventProcessed(env: ConsumerEnv, eventId: string): Promise<void> {
  await env.DB_AUDIT
    .prepare(`UPDATE webhook_events SET status = 'processed', processed_at = ?, last_error = NULL WHERE id = ?`)
    .bind(new Date().toISOString(), eventId)
    .run();
}

async function markPlaidEventFailed(env: ConsumerEnv, eventId: string, error: string): Promise<void> {
  await env.DB_AUDIT
    .prepare(`UPDATE webhook_events SET status = 'failed', last_attempt_at = ?, last_error = ?, attempts = attempts + 1 WHERE id = ?`)
    .bind(new Date().toISOString(), error, eventId)
    .run();
}

// ── Billing queue consumer ────────────────────────────────────────────────────

async function handleBillingBatch(
  batch: MessageBatch<BillingQueueMessage>,
  env: ConsumerEnv,
): Promise<void> {
  for (const message of batch.messages) {
    try {
      await processBillingEvent(message.body, env);
      message.ack();
    } catch (err) {
      log.error("billing_message_failed", { err });
      message.retry();
    }
  }
}

async function processBillingEvent(msg: BillingQueueMessage, env: ConsumerEnv): Promise<void> {
  // Same strangler pattern: the heavy lift (subscription upserts, customer
  // resolution) lives in the main worker's /api/webhooks/paddle route. We
  // just dedupe-record here so the main route can short-circuit duplicates.
  await writeAudit(env, null, "billing_queue_received", {
    eventId: msg.eventId,
    eventType: msg.eventType,
  });
}

// ── Email queue consumer ─────────────────────────────────────────────────────

async function handleEmailBatch(
  batch: MessageBatch<EmailQueueMessage>,
  env: ConsumerEnv,
): Promise<void> {
  for (const message of batch.messages) {
    try {
      await sendQueuedEmail(message.body, env);
      message.ack();
    } catch (err) {
      log.error("email_message_failed", { err, type: message.body?.type, attempts: message.attempts });
      // Surfaces on the admin dashboard so a message cycling toward the DLQ
      // is visible BEFORE it drops — `email.send_failed` only covers Resend
      // rejections, not messages that never reach the API.
      writeMetric(env, "email.message_failed", {
        label1: message.body?.type ?? "unknown",
        label2: String(message.attempts),
      });
      message.retry();
    }
  }
}

/** Minimal HTML → text fallback for the queued emails. HTML-only mail is
 *  down-ranked by spam filters; every send gets a text alternative. Mirrors
 *  the approach in lib/email.ts htmlToText (kept local — the consumer is a
 *  separate bundle). */
function htmlToText(html: string): string {
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/<head[\s\S]*?<\/head>/gi, "")
    .replace(/<a\b[^>]*href="([^"]*)"[^>]*>(.*?)<\/a>/gi, "$2 ($1)")
    .replace(/<\/(p|div|tr|h[1-6]|li)>/gi, "\n")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&amp;/g, "&").replace(/&nbsp;/g, " ")
    .replace(/&rarr;/g, "→").replace(/&middot;/g, "·")
    .replace(/&apos;/g, "'").replace(/&quot;/g, '"')
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .split("\n").map((l) => l.trim()).join("\n")
    .trim();
}

/**
 * Deterministic idempotency key for a queued email, so a Cloudflare Queue
 * retry (message.retry — up to max_retries) never produces a SECOND Resend
 * send when the first send actually succeeded but the consumer didn't observe
 * the 2xx (timeout / eviction / transient 5xx). The dedup `notification_log`
 * row is written by the PRODUCER cron before enqueue and is never re-checked
 * here, so without this a retry was a fresh, un-deduped send — multiplying the
 * largest mail event of the month (monthly_report: one per active user) by up
 * to 4× during any Resend hiccup.
 *
 * Resend retains an Idempotency-Key for 24h; the key is built from the
 * message's stable identity (type + recipient + the per-type discriminator),
 * so two genuinely-different sends to the same person never collide while a
 * retry of the same logical send always does.
 */
function emailIdempotencyKey(msg: EmailQueueMessage, recipient: string): string {
  const m = msg as Record<string, unknown>;
  // Per-type discriminator: the field(s) that make a send unique beyond the
  // recipient. Anything not listed falls back to type+recipient alone, which
  // is correct for the once-per-event lifecycle notices.
  const disc =
    msg.type === "monthly_report"          ? String(m.month ?? "")
    : msg.type === "trial_email"           ? String(m.stage ?? "")
    : msg.type === "winback"               ? String(m.stage ?? "")
    : msg.type === "win_of_week"           ? String(m.winTitle ?? "")
    : msg.type === "bank_disconnect_warning" ? String(m.daysUntilDisconnect ?? "")
    : msg.type === "renewal_reminder"      ? String(m.renewsAt ?? "")
    // Billing lifecycle: dedup within the current calendar month so a Resend
    // retry (same month, same recipient) is a no-op, but a genuine second
    // event the following month is a fresh send. trial_ending uses the
    // specific end date — one email per trial period, not one per month.
    : msg.type === "payment_failed"          ? new Date().toISOString().slice(0, 7)
    : msg.type === "subscription_renewed"    ? new Date().toISOString().slice(0, 7)
    : msg.type === "trial_ending"            ? String(m.trialEndsAt ?? "")
    // One send per (lead, step) — key: coach_nurture:<email>:<step>.
    : msg.type === "coach_nurture"           ? String(m.step ?? "")
    // One send per (applicant, step) — key: coach_reengagement:<email>:<step>.
    : msg.type === "coach_reengagement"      ? String(m.step ?? "")
    // One send per (user, step) — key: activation_nudge:<email>:<step>.
    : msg.type === "activation_nudge"        ? String(m.step ?? "")
    // One send per (coach, step) — key: coach_onboarding:<email>:<step>.
    : msg.type === "coach_onboarding"        ? String(m.step ?? "")
    // Once per (coach, calendar month) — a Queue retry the same month is a
    // no-op; the producer's notification_log dedup owns the monthly cadence.
    : msg.type === "coach_seat_utilization"  ? new Date().toISOString().slice(0, 7)
    // Once per (user, calendar month) — a Queue retry the same month is a
    // no-op; the producer's 6-month notification_log window owns the cadence.
    : msg.type === "coach_directory_nudge"   ? new Date().toISOString().slice(0, 7)
    // coach_plan_recovery / plus_upsell / annual_switch: once ever —
    // type+recipient alone is the identity.
    : "";
  return `${msg.type}:${recipient}:${disc}`.slice(0, 256);
}

async function sendQueuedEmail(msg: EmailQueueMessage, env: ConsumerEnv): Promise<void> {
  // Outbound email is suppressed on the deployed dev worker — only production
  // reaches real inboxes (see suppressOutboundMessaging). This queue path hits
  // the Resend API directly (it doesn't route through lib/email's trackedSend),
  // so it needs its own gate. Pass env.ENVIRONMENT explicitly — this is a plain
  // Worker, not OpenNext, so process.env may not be populated.
  if (suppressOutboundMessaging(env.ENVIRONMENT)) {
    log.info("email_suppressed_non_prod", { type: msg.type });
    writeMetric(env, "email.suppressed_non_prod", { label1: msg.type });
    return;
  }

  // Recipient resolution. Older message shapes carry `email` directly;
  // the cron-generated shapes carry only userId and we look up the email
  // via Supabase admin API so we never serialize PII through the queue.
  let recipient: string | null = null;
  if ("email" in msg && msg.email) {
    recipient = msg.email;
  } else if ("userId" in msg && msg.userId) {
    recipient = await lookupUserEmail(env, msg.userId);
  }
  if (!recipient) {
    log.warn("email_no_recipient", { type: msg.type });
    writeMetric(env, "email.no_recipient", { label1: msg.type });
    return;
  }

  // For marketing emails, fetch the user's DB unsubscribe token so we can
  // set RFC 8058 List-Unsubscribe headers (used by email clients' one-click
  // unsubscribe button) and populate the reengage footer. Transactional
  // types (bank warnings, trial emails) skip this — CAN-SPAM prohibits
  // List-Unsubscribe on required transactional mail.
  const MARKETING_TYPES = new Set(["reengage", "mid_month_nudge", "win_of_week", "monthly_report", "winback"]);

  // Marketing mail carrying its OWN stored unsubscribe token (the
  // coach-nurture drip's non-user leads + the coach re-engagement drip,
  // whose recipients are users but unsubscribe per-channel via the
  // enrollment row's token, not the profiles token). Gets every marketing
  // safeguard below (bounce suppression, per-recipient daily cap, marketing
  // from-address) but is deliberately NOT in MARKETING_TYPES — that set
  // doubles as the Cloudflare Email Sending routing list, and this mail
  // stays Resend-only (personal reply-to sender, low volume).
  const LEAD_MARKETING_TYPES = new Set(["coach_nurture", "coach_reengagement"]);

  // Marketing drip mail to USERS (activation drip + the coach-funnel flows).
  // Gets every marketing safeguard below plus the profiles unsubscribe token /
  // product_updates footer (the recipient HAS a profiles row, unlike
  // LEAD_MARKETING_TYPES), but is deliberately NOT in MARKETING_TYPES — that
  // set doubles as the Cloudflare Email Sending routing list, and these drips
  // stay Resend-only (the day-7 founder notes carry a personal reply_to;
  // volume is one email per signup/coach per step).
  const USER_DRIP_TYPES = new Set([
    "activation_nudge",
    "coach_onboarding",
    "coach_plan_recovery",
    "coach_seat_utilization",
    "plus_upsell",
    "annual_switch",
    "coach_directory_nudge",
  ]);
  const isMarketingSend =
    MARKETING_TYPES.has(msg.type) || LEAD_MARKETING_TYPES.has(msg.type) || USER_DRIP_TYPES.has(msg.type);

  // Provider split (2026-07-07): the deferrable digest types go out via the
  // Cloudflare Email Sending binding when it's bound ($0.35/1k past the
  // included 3k/mo vs Resend's $0.90/1k overage) with a KV idempotency marker
  // (the binding has no server-side Idempotency-Key) and a fall-through to
  // the Resend path below on any failure. Everything else on this queue —
  // billing lifecycle, bank warnings, coach/household notices — stays on
  // Resend (established reputation; low volume).
  const viaCloudflare = MARKETING_TYPES.has(msg.type) && !!env.EMAIL_SEND;

  // Resend plan-limit gate. Everything on this queue is a digest / nudge /
  // re-engagement email — deferrable, not transactional (magic-link,
  // billing, deletion go through the inline trackedSend path, NOT here). At
  // >= 95% of the plan's monthly send allowance we DROP these so we don't
  // tip into Resend overage billing on non-critical mail. The cost-alert
  // cron already emails the admin at 80%, so this is the hard backstop.
  // Cloudflare-routed sends skip it here (they don't consume the Resend
  // plan) — the gate re-applies if the send falls back to Resend below.
  if (!viaCloudflare && (await emailPlanLimitReached(env))) {
    log.warn("email_plan_limit_skip", { type: msg.type });
    writeMetric(env, "email.plan_limit_skipped", { label1: msg.type });
    return;
  }

  // Per-recipient daily ceiling on NON-transactional mail. Each email type
  // dedups independently (producer notification_log), but nothing caps the
  // TOTAL count to one address — a cron bug, an activity storm, or several
  // marketing types landing the same day could pile up. >MARKETING_DAILY_CAP
  // deferrable emails/day to one person is a runaway, not a feature, so drop
  // the overflow. This protects deliverability (bounce/complaint cost) as much
  // as Resend spend. Transactional mail (renewal_reminder, bank/coach/household
  // lifecycle notices) is exempt — it's required and low-volume. Best-effort:
  // a KV failure must never block a send (fail-open).
  // Bounce/complaint suppression (fed by the Resend webhook via KV,
  // lib/email/bounce-suppression.ts). A hard-bounced or complaining address
  // gets NO more deferrable digest mail on EITHER provider — repeated sends
  // to known-bad addresses is pure reputation damage. Transactional
  // lifecycle mail on this queue is exempt (required + low-volume). Fails
  // open: a KV error never blocks a send.
  if (isMarketingSend) {
    const suppression = await getEmailSuppression(env.KV_CACHE, recipient);
    if (suppression) {
      log.warn("email_bounce_suppressed_skip", { type: msg.type, kind: suppression.kind });
      writeMetric(env, "email.bounce_suppressed", { label1: msg.type, label2: suppression.kind });
      return;
    }
  }

  if (isMarketingSend) {
    const day = new Date().toISOString().slice(0, 10);
    const capKey = `email_daily:${recipient}:${day}`;
    try {
      const sent = Number((await env.KV_CACHE.get(capKey)) ?? "0");
      if (sent >= MARKETING_DAILY_CAP) {
        log.warn("email_daily_cap_skip", { type: msg.type, sent });
        writeMetric(env, "email.daily_cap_skipped", { label1: msg.type });
        return;
      }
    } catch { /* fail-open — telemetry/KV read must not suppress mail */ }
  }

  let unsubToken: string | null = null;
  if ((MARKETING_TYPES.has(msg.type) || USER_DRIP_TYPES.has(msg.type)) && "userId" in msg && msg.userId) {
    try {
      const row = await env.DB_CORE
        .prepare("SELECT unsubscribe_token FROM profiles WHERE id = ? LIMIT 1")
        .bind(msg.userId)
        .first<{ unsubscribe_token: string | null }>();
      unsubToken = row?.unsubscribe_token ?? null;
    } catch { /* best-effort — send without headers on DB failure */ }
  }

  const { subject, html } = await renderEmail(msg, env, unsubToken);
  if (!subject || !html) {
    log.warn("email_no_body", { type: msg.type });
    writeMetric(env, "email.no_body", { label1: msg.type });
    return;
  }

  const siteUrl = "https://makeitcompound.com";
  // Stored-token mail (coach_nurture / coach_reengagement) carries its own
  // enrollment-row unsubscribe token — resolved by the SAME /unsubscribe
  // route under the matching channel (the channel name equals the message
  // type for both).
  const leadUnsubUrl =
    msg.type === "coach_nurture" || msg.type === "coach_reengagement"
      ? `${siteUrl}/unsubscribe?token=${encodeURIComponent(msg.unsubToken)}&channel=${msg.type}`
      : null;
  const unsubUrl = unsubToken
    ? `${siteUrl}/unsubscribe?token=${encodeURIComponent(unsubToken)}&channel=product_updates`
    : leadUnsubUrl;
  const unsubHeaders = unsubUrl
    ? {
        "List-Unsubscribe": `<${unsubUrl}>`,
        "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
      }
    : undefined;

  // Provider-agnostic idempotency marker (2026-07-07). A Queue retry after a
  // successful-but-unobserved send must be a no-op regardless of WHICH provider
  // delivered. The marker used to be CF-only and written only on CF success, so
  // a CF-failure → Resend-fallback-success → lost-ack → retry re-sent via CF (a
  // SECOND email; Resend's own Idempotency-Key can't dedup a cross-provider CF
  // send). This single marker is checked before EITHER send and written after
  // EITHER succeeds. The legacy `email_sent_cf:` key is still READ (never
  // written) so in-flight retries from the prior build still dedup.
  const idemKey = emailIdempotencyKey(msg, recipient);
  const sentMarker = `email_sent:${idemKey}`;
  const alreadySent =
    (await env.KV_CACHE.get(sentMarker).catch(() => null)) ??
    (await env.KV_CACHE.get(`email_sent_cf:${idemKey}`).catch(() => null));
  if (alreadySent) {
    writeMetric(env, "email.dedup", { label1: msg.type });
    return;
  }

  // Cloudflare attempt for digest types. Any send failure falls through to the
  // Resend path below — EXCEPT a suppressed recipient (prior hard bounce / spam
  // report): re-sending to a bad address via Resend just burns reputation on
  // the second provider too.
  if (viaCloudflare && env.EMAIL_SEND) {
    try {
      await sendViaCloudflare(env.EMAIL_SEND, {
        to: recipient,
        subject,
        html,
        text: htmlToText(html),
        headers: unsubHeaders,
      });
      await markEmailSent(env, sentMarker);
      writeMetric(env, "email.sent", { label1: msg.type, label2: "cloudflare" });
      // Atomic D1 counter (lib/ops-counters.ts) — the old KV get-then-put raced
      // under queue-consumer concurrency and silently undercounted. Same key
      // string the cost-alert cron reads, just no more TTL (the month-scoped
      // key naturally bounds the table; LOG_RETENTION prunes rows >60d old).
      void bumpOpsCounter(env.DB_CORE, `email_cf_sent:${new Date().toISOString().slice(0, 7)}`, 1)
        .catch((err) => log.warn("ops_counter_bump_failed", { err, key: "email_cf_sent" }));
      bumpDailyMarketingCounter(env, recipient);
      return;
    } catch (err) {
      if (isCfRecipientSuppressed(err)) {
        log.warn("email_cf_recipient_suppressed", { type: msg.type });
        writeMetric(env, "email.cf_suppressed", { label1: msg.type });
        return;
      }
      log.warn("email_cf_send_failed_falling_back", { err, type: msg.type });
      writeMetric(env, "email.cf_send_failed", { label1: msg.type });
      void bumpOpsCounter(env.DB_CORE, `email_cf_failed:${new Date().toISOString().slice(0, 10)}`, 1)
        .catch((bumpErr) => log.warn("ops_counter_bump_failed", { err: bumpErr, key: "email_cf_failed" }));
      // Falling back onto the Resend plan — re-apply the gate we skipped.
      if (await emailPlanLimitReached(env)) {
        log.warn("email_plan_limit_skip", { type: msg.type });
        writeMetric(env, "email.plan_limit_skipped", { label1: msg.type });
        return;
      }
    }
  }

  // Resend path. Plain HTML — Resend dynamic templates are optional and the
  // body we generate is self-contained. 15s timeout guards against a hung
  // Resend API stalling the queue batch.
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15_000);
  let res: Response;
  try {
    res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${env.RESEND_API_KEY}`,
        "Content-Type": "application/json",
        // Server-side dedup so a Queue retry after a successful-but-unobserved
        // send is a no-op instead of a duplicate email (see emailIdempotencyKey).
        "Idempotency-Key": emailIdempotencyKey(msg, recipient),
      },
      body: JSON.stringify({
        from: isMarketingSend
          ? (env.RESEND_MARKETING_FROM ||
              // Nurture copy and the day-7 founder notes (activation + coach
              // onboarding) are peer-to-peer from David ("hit reply and tell
              // me"), so personalize the display name on the same verified
              // marketing mailbox and route replies to the admin address.
              (msg.type === "coach_nurture" ||
               msg.type === "coach_reengagement" ||
               (msg.type === "activation_nudge" && msg.step === "day_7") ||
               (msg.type === "coach_onboarding" && msg.step === "day_7")
                ? "David at Make It Compound <hello@makeitcompound.com>"
                : "Compound <hello@makeitcompound.com>"))
          : "Compound <hello@makeitcompound.com>",
        to: [recipient],
        subject,
        html,
        text: htmlToText(html),
        ...((msg.type === "coach_nurture" ||
             msg.type === "coach_reengagement" ||
             (msg.type === "activation_nudge" && msg.step === "day_7") ||
             (msg.type === "coach_onboarding" && msg.step === "day_7")) &&
            env.ADMIN_ALERT_EMAIL
          ? { reply_to: env.ADMIN_ALERT_EMAIL }
          : {}),
        ...(unsubHeaders && { headers: unsubHeaders }),
      }),
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timeout);
  }
  if (!res.ok) {
    writeMetric(env, "email.send_failed", { label1: msg.type, label2: String(res.status) });
    throw new Error(`Resend failed ${res.status}: ${await res.text()}`);
  }

  // Write the provider-agnostic marker so a Queue retry after this send is a
  // no-op — including the CF-fallback path (viaCloudflare send failed, this
  // Resend send succeeded), the exact cross-provider double-send this guards.
  await markEmailSent(env, sentMarker);
  writeMetric(env, "email.sent", { label1: msg.type });

  // Bump the monthly send counter so the admin cost dashboard sees the
  // traffic and the threshold alerter can warn before plan limits hit.
  // Fire-and-forget — never block the email send on bookkeeping.
  void bumpEmailCounter(env).catch((err) =>
    log.warn("email_counter_bump_failed", { err }),
  );

  // Bump the per-recipient daily marketing counter that gates the ceiling
  // above (also bumped by the Cloudflare path — the cap is per-recipient
  // volume, not per-provider spend).
  if (isMarketingSend) {
    bumpDailyMarketingCounter(env, recipient);
  }
}

/**
 * Write the provider-agnostic sent marker (48h TTL) so a Queue retry after a
 * successful-but-unobserved send is a true no-op regardless of which provider
 * (Cloudflare or Resend) delivered. Best-effort: a KV write failure only risks
 * one duplicate on a retry, never blocks the send.
 */
async function markEmailSent(env: ConsumerEnv, marker: string): Promise<void> {
  await env.KV_CACHE
    .put(marker, "1", { expirationTtl: 60 * 60 * 48 })
    .catch((err) => log.warn("email_sent_marker_write_failed", { err }));
}

/** Max non-transactional (marketing/digest) emails to one recipient per day. */
const MARKETING_DAILY_CAP = 3;

/**
 * Bump the per-recipient daily marketing counter that gates
 * MARKETING_DAILY_CAP. Non-atomic read-modify-write (KV has no INCR) — good
 * enough for a soft cap; a lost race just lets one extra through. 2-day TTL
 * self-expires. Fire-and-forget.
 */
function bumpDailyMarketingCounter(env: ConsumerEnv, recipient: string): void {
  const day = new Date().toISOString().slice(0, 10);
  bumpSoftKvCounter(env, `email_daily:${recipient}:${day}`, 60 * 60 * 48);
}

/**
 * Increment a KV counter key. Non-atomic read-modify-write (KV has no INCR)
 * — a lost race under-counts by one, fine for soft caps and cost-alert
 * tripwires, never for billing. Fire-and-forget; never throws. Also feeds
 * the Cloudflare-email usage/failure counters the cost-alert cron reads
 * (`email_cf_sent:<YYYY-MM>`, `email_cf_failed:<YYYY-MM-DD>`).
 */
function bumpSoftKvCounter(env: ConsumerEnv, key: string, ttlSeconds: number): void {
  void (async () => {
    const current = Number((await env.KV_CACHE.get(key)) ?? "0");
    await env.KV_CACHE.put(key, String(current + 1), { expirationTtl: ttlSeconds });
  })().catch((err) => log.warn("kv_counter_bump_failed", { err, key }));
}

async function lookupUserEmail(env: ConsumerEnv, userId: string): Promise<string | null> {
  if (!env.SUPABASE_SERVICE_ROLE_KEY || !env.NEXT_PUBLIC_SUPABASE_URL) return null;
  try {
    const res = await fetch(
      `${env.NEXT_PUBLIC_SUPABASE_URL}/auth/v1/admin/users/${encodeURIComponent(userId)}`,
      {
        headers: {
          "Authorization": `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`,
          "apikey":         env.SUPABASE_SERVICE_ROLE_KEY,
        },
      },
    );
    if (!res.ok) return null;
    const j = await res.json() as { email?: string };
    return j.email ?? null;
  } catch {
    return null;
  }
}

/**
 * True when this month's Resend send count is at/above 95% of plan. Reads the
 * same email_send_counters row the admin dashboard + cost alerter use. The
 * plan limit + stop fraction are single-sourced in lib/email/plan-limit.ts
 * (shared with the cost-alert cron). Fails OPEN (returns false) on any error —
 * a telemetry read must never silently suppress mail; the 80% admin alert is
 * the early-warning layer.
 */
async function emailPlanLimitReached(env: ConsumerEnv): Promise<boolean> {
  try {
    const planLimit = resendPlanLimit(env as unknown as { RESEND_PLAN_LIMIT?: string });
    const month = new Date().toISOString().slice(0, 7);
    const row = await env.DB_AUDIT
      .prepare("SELECT count FROM email_send_counters WHERE period_month = ? LIMIT 1")
      .bind(month)
      .first<{ count: number }>();
    const count = row?.count ?? 0;
    return count >= planLimit * EMAIL_PLAN_STOP_FRACTION;
  } catch (err) {
    log.warn("email_plan_limit_check_failed", { err });
    return false; // fail-open
  }
}

async function bumpEmailCounter(env: ConsumerEnv): Promise<void> {
  // When the Resend webhook is configured, /api/webhooks/resend is the source
  // of truth for email_send_counters — it bumps once per `email.sent` Svix
  // delivery for the WHOLE Resend account (including these consumer sends),
  // dedup'd by svix-id. Skip the local increment so the count isn't doubled
  // (which would trip emailPlanLimitReached's 0.95 stop early and drop queued
  // lifecycle mail). Mirrors trackEmailSend in lib/email.ts.
  if (env.RESEND_WEBHOOK_SECRET) return;
  const month = new Date().toISOString().slice(0, 7);
  await env.DB_AUDIT
    .prepare(
      `INSERT INTO email_send_counters (period_month, count)
       VALUES (?, 1)
       ON CONFLICT(period_month) DO UPDATE SET
         count = count + 1,
         updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')`,
    )
    .bind(month)
    .run();
}

// Exported (not otherwise part of this module's public surface) so tests can
// exercise the mid_month_nudge/winback render-time AI generation directly —
// sendQueuedEmail itself stays unexported (deeply gated behind the
// plan-limit/bounce-suppression/daily-cap checks with no clean seam).
export async function renderEmail(msg: EmailQueueMessage, env: ConsumerEnv, unsubToken: string | null = null): Promise<{ subject: string; html: string }> {
  const siteUrl = "https://makeitcompound.com";
  // Branded shell shared by every consumer email. Mirrors the OTP / magic-link
  // design (logo mark + "Compound" wordmark + tagline above the card, brand
  // accent bar across the top of the card) so every email — auth and
  // transactional — shares one look. Kept in sync by hand with the identical
  // shell in lib/email.ts (`emailChrome`) + lib/email/templates/* — the
  // consumer worker can't import lib/email without pulling half the app in.
  // The logo mark is a hosted PNG (<img>, not SVG — SVG doesn't render in
  // Gmail/Outlook); the wordmark text below it survives image-blocking.
  // `audience` picks the tagline: message types whose RECIPIENT is a coach
  // pass "coach" (→ brandCopy.taglineCoach); client-recipient mail ABOUT a
  // coach stays "consumer".
  const wrap = (innerHtml: string, footerHtml = "", audience: "consumer" | "coach" = "consumer") => `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body style="margin:0;padding:0;background:#FBFAF4;font-family:system-ui,-apple-system,sans-serif;color:#11281F">
<div style="max-width:560px;margin:0 auto;padding:40px 16px">
<div style="text-align:center;margin-bottom:24px">
<img src="${siteUrl}/icon-192.png" width="46" height="46" alt="Compound" style="display:block;margin:0 auto 10px;border-radius:12px" />
<div style="font-size:19px;font-weight:800;letter-spacing:-0.01em;color:#0E5A41">Compound</div>
<div style="margin-top:5px;font-size:12.5px;font-style:italic;color:#5B7567">${audience === "coach" ? brandCopy.taglineCoach : brandCopy.tagline}</div>
</div>
<div style="background:#fff;border:1px solid #EAEFEC;border-radius:16px;overflow:hidden;box-shadow:0 1px 4px rgba(17,40,31,0.05)">
<div style="height:4px;background:linear-gradient(90deg,#0E5A41 0%,#1C8A64 55%,#5FC79B 100%)"></div>
<div style="padding:36px 32px">
${innerHtml}
${footerHtml}
</div>
</div>
<div style="text-align:center;padding:22px 8px 0">
<p style="margin:0;font-size:12px;color:#A8B5AF;line-height:1.6">Sent by <a href="${siteUrl}" style="color:#5B7567;text-decoration:none">Make It Compound</a> &middot; Questions? <a href="mailto:hello@makeitcompound.com" style="color:#5B7567;text-decoration:none">hello@makeitcompound.com</a></p>
</div>
</div></body></html>`;

  // Branded CTA button (email-safe table cell) + evergreen hero card for
  // high-impact moments. Use these in new / upgraded templates.
  const btn = (href: string, label: string) =>
    `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:6px 0"><tr><td bgcolor="#0E5A41" style="border-radius:12px"><a href="${href}" style="display:inline-block;padding:13px 26px;font-size:15px;font-weight:700;color:#ffffff;text-decoration:none;border-radius:12px">${label}</a></td></tr></table>`;
  const heroCard = (title: string, body: string, emoji = "") =>
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#0E5A41" style="background-color:#0E5A41;background-image:linear-gradient(135deg,#0F624A 0%,#0A3B2B 100%);border-radius:16px;margin:6px 0"><tr><td style="padding:26px 24px;text-align:center">${emoji ? `<div style="font-size:34px;line-height:1;margin-bottom:10px">${emoji}</div>` : ""}<p style="margin:0 0 8px;font-size:18px;font-weight:700;color:#ffffff;line-height:1.35">${title}</p><p style="margin:0;font-size:15px;color:#D7E9E0;line-height:1.6">${body}</p></td></tr></table>`;
  // Referral nudge for the celebratory emails (win_of_week, monthly_report).
  // Renders ONLY when the producing cron resolved a code for an eligible user
  // (msg.referralCode via getReferralCodeForEmail); no code → empty string,
  // the email is byte-identical to the pre-referral version. Copy mirrors
  // /app/settings/refer: both sides get a free month once the referred
  // friend's FIRST PAID charge lands (never at trial start; annual = 1/12
  // off the next renewal).
  const referralBlock = (code: string | undefined, lead: string) =>
    code
      ? `<div style="margin-top:22px;padding-top:16px;border-top:1px solid #EAEFEC"><p style="margin:0;font-size:13px;color:#5B7567;line-height:1.65">${lead} Give a month, get a month — when they join through your link and become a paying member, you <strong>both</strong> get a free month of Compound (on annual plans it lands as 1/12 off the next renewal).</p><p style="margin:8px 0 0;font-size:13px;line-height:1.6"><a href="${siteUrl}/r/${encodeURIComponent(code)}" style="color:#0E5A41;font-weight:600">${siteUrl.replace(/^https?:\/\//, "")}/r/${escapeHtml(code)}</a></p></div>`
      : "";

  switch (msg.type) {
    case "bank_disconnect_warning":
      // The reaper's warn must NOT use the "hasn't synced / reconnect" copy:
      // a lapsed subscriber's banks sync fine, and the sub gate blocks
      // /app/accounts anyway — resubscribing is the only action that stops
      // the revoke, so the copy says so (what happened → what it means →
      // what to do). /app/settings/billing is always-allowed for a gated
      // consumer, so the CTA never bounces off the gate.
      if (msg.reason === "entitlement_lapsed") {
        return {
          subject: `Your bank connections will be removed in ${msg.daysUntilDisconnect} days`,
          html: wrap(`<p>Your Compound subscription has ended. In <strong>${msg.daysUntilDisconnect} days</strong> we'll remove your connected bank accounts. Your transaction history stays, but live syncing stops — and if you come back later you'd need to re-link each bank by hand.</p><p>Resubscribe before then and your bank connections carry over untouched.</p><p><a href="${siteUrl}/app/settings/billing" style="display:inline-block;padding:12px 20px;background:#0E5A41;color:#fff;text-decoration:none;border-radius:12px;font-weight:600">Resubscribe</a></p>`),
        };
      }
      return {
        subject: `We'll disconnect your bank in ${msg.daysUntilDisconnect} days`,
        html: wrap(`<p>Your bank hasn't synced in a while. We'll disconnect it in <strong>${msg.daysUntilDisconnect} days</strong> unless you reconnect.</p><p><a href="${siteUrl}/app/accounts" style="display:inline-block;padding:12px 20px;background:#0E5A41;color:#fff;text-decoration:none;border-radius:12px;font-weight:600">Reconnect now</a></p>`),
      };
    case "bank_disconnected_inactive":
      return {
        subject: "Your bank connection has been removed",
        html: wrap(`<p>We've disconnected your inactive bank. Your historical transactions stay; you can reconnect anytime.</p><p><a href="${siteUrl}/app/accounts" style="display:inline-block;padding:12px 20px;background:#0E5A41;color:#fff;text-decoration:none;border-radius:12px;font-weight:600">Reconnect a bank</a></p>`),
      };
    case "reengage": {
      // AI-personalised copy from real spending signals, framed in the
      // user's budget method — see lib/ai/summaries (Sprint 3). Falls back
      // to the method-neutral generator (lib/ai/reengage.ts) and then a
      // generic template if the model call fails or no useful financial
      // snapshot is available.
      const { generateReengagement } = await import("@/lib/ai/summaries");
      // env shape matches CompoundEnv at runtime for the fields the helper
      // uses (DB_LEDGER, DB_CORE, KV_CACHE, AI). Cast bypasses the strict
      // type mismatch between the consumer env and the Next.js env type.
      const copy = await generateReengagement(env as unknown as import("@/lib/db/env").CompoundEnv, msg.userId);
      return {
        subject: copy.subject,
        html: wrap(
          `<p style="color:#5B7567;font-size:14px;margin:0 0 8px">${escapeHtml(copy.previewText)}</p>
           <h2 style="margin:0 0 16px;font-size:20px">${escapeHtml(copy.bodyHeadline)}</h2>
           <p><a href="${siteUrl}/app" style="display:inline-block;padding:12px 20px;background:#0E5A41;color:#fff;text-decoration:none;border-radius:12px;font-weight:600">Open your dashboard</a></p>`,
          unsubToken ? unsubFooterDb(unsubToken, "product_updates", siteUrl) : "",
        ),
      };
    }
    case "mid_month_nudge": {
      // AI subject generation moved to RENDER time (2026-07-16 Workers-AI
      // cost fix) — this runs AFTER the dev-outbound suppression, Resend
      // plan-limit stop, bounce/complaint suppression, and per-recipient
      // daily cap above, so a suppressed recipient no longer costs a
      // discarded model call. A legacy in-flight message (deploy window)
      // already carries a pre-generated `subject` — render it unchanged,
      // never re-deriving (and never re-billing) it.
      const subject = "subject" in msg
        ? msg.subject
        : await generateSubject(env as unknown as NudgeEnv, msg.firstName, msg.status, msg.aiOk);
      return {
        subject,
        html: wrap(
          `<p style="margin:0 0 6px;font-size:11px;font-weight:700;letter-spacing:0.14em;text-transform:uppercase;color:#9C6210">Mid-month check-in</p>
           <p style="margin:0 0 22px;font-size:16px;color:#11281F;line-height:1.65">${escapeHtml(msg.body)}</p>
           <div style="text-align:center">${btn(`${siteUrl}/app`, "Open dashboard →")}</div>`,
          unsubFooter(msg.unsubToken, "nudge", siteUrl),
        ),
      };
    }
    case "win_of_week":
      return {
        subject: msg.subject,
        html: wrap(
          `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
  <tr><td style="padding-bottom:6px">
    <p style="margin:0;font-size:11px;font-weight:700;letter-spacing:0.14em;text-transform:uppercase;color:#9C6210">Win of the Week</p>
  </td></tr>
  <tr><td style="padding-bottom:18px">
    <p style="margin:0;font-size:16px;color:#11281F">Hey ${escapeHtml(msg.firstName)},</p>
  </td></tr>
  <tr><td style="padding-bottom:24px">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#0E5A41" style="background-color:#0E5A41;background-image:linear-gradient(135deg,#0F624A 0%,#0A3B2B 100%);border-radius:16px">
      <tr><td style="padding:30px 24px;text-align:center">
        <div style="font-size:40px;line-height:1;margin-bottom:10px">🎉</div>
        <p style="margin:0 0 10px;font-size:21px;font-weight:700;color:#ffffff;line-height:1.3">${escapeHtml(msg.winTitle)}</p>
        <p style="margin:0;font-size:15px;color:#D7E9E0;line-height:1.65">${escapeHtml(msg.winNarrative)}</p>
      </td></tr>
    </table>
  </td></tr>
  <tr><td align="center" style="padding-bottom:22px">
    <table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>
      <td bgcolor="#D9952B" style="border-radius:12px">
        <a href="${siteUrl}/app" style="display:inline-block;padding:13px 30px;font-size:15px;font-weight:700;color:#11281F;text-decoration:none;border-radius:12px">See your dashboard &rarr;</a>
      </td>
    </tr></table>
  </td></tr>
  <tr><td>
    <p style="margin:0;font-size:14px;color:#5B7567;line-height:1.65">Small wins compound. Keep it going — we'll be watching for your next one.</p>
    <p style="margin:10px 0 0;font-size:13px;color:#5B7567;line-height:1.6">Proud of this one? <a href="${siteUrl}/app/share-your-story" style="color:#0E5A41;font-weight:600">Share your story</a> — with your OK, it could land on our homepage.</p>
    ${referralBlock(msg.referralCode, "Someone you know is chasing a win like this too.")}
  </td></tr>
</table>`,
          unsubFooter(msg.unsubToken, "wins", siteUrl),
        ),
      };
    case "monthly_report":
      // Full template lives in lib/email/templates/monthly-report.ts but
      // that import would pull half the app into the consumer worker.
      // Send a compact summary here; the dashboard has the full report.
      return {
        subject: msg.subject,
        html: wrap(
          `<p>Hey ${escapeHtml(msg.firstName)} — your monthly report is ready in the dashboard.</p><p><a href="${siteUrl}/app/reports" style="display:inline-block;padding:12px 20px;background:#0E5A41;color:#fff;text-decoration:none;border-radius:12px;font-weight:600">Open your report</a></p><p style="font-size:13px"><a href="${siteUrl}/api/reports/monthly/${encodeURIComponent(msg.month)}/pdf" style="color:#0E5A41;font-weight:600">⬇ Download PDF</a></p>${referralBlock(msg.referralCode, "Know someone who'd want their own month in numbers?")}`,
          unsubFooter(msg.unsubToken, "monthly_report", siteUrl),
        ),
      };
    case "winback": {
      // Day 1: state the retention hook once, no guilt. Day 7: the AI
      // observation when the cron produced one, else a generic check-in.
      // Day 30: brief, warm, final — the user leaves the sequence after this.
      //
      // Day-7 AI generation moved to RENDER time (2026-07-16 Workers-AI cost
      // fix): the producer (src/workers/cron/winback.ts) used to call the
      // model before enqueueing, so a recipient later dropped by the
      // dev-outbound suppression / Resend plan-limit stop / bounce
      // suppression / daily cap above still cost a discarded model call. It
      // now flags `pendingObservation` and this generates the observation
      // AFTER those gates. Side effect: this also decouples the model call
      // from the producer's EMAIL_QUEUE.send → notification_log INSERT
      // ordering, so a notification_log write failure between those two
      // statements can no longer double up a model call on retry. Legacy
      // in-flight messages (pre-deploy) already carry the final
      // `observation` (or omit it — thin data / opted out) and skip
      // regeneration here.
      const observation = msg.pendingObservation
        ? (await generateDay7Observation(env as unknown as WinbackEnv, msg.userId)) ?? undefined
        : msg.observation;
      const paragraphs =
        msg.stage === "day_1"
          ? [
              `Your subscription has ended, but your budget setup is saved. If you come back within 12 months, you can restore your full setup right where you left off.`,
            ]
          : msg.stage === "day_7"
          ? observation
            ? [
                escapeHtml(observation),
                `That progress is saved and waiting — resubscribe any time within 12 months and pick up right where you left off.`,
              ]
            : [
                `Just checking in — your budget, categories, goals, and transaction history are all exactly where you left them. Resubscribe any time within 12 months and pick up where you left off.`,
              ]
          : [
              `Just a note — your Compound setup is still saved and your door is always open. No pressure.`,
              `If life got expensive or complicated, that's exactly when a budget is most useful.`,
            ];
      const ctaLabel = msg.stage === "day_30" ? "Come back" : "Reactivate";
      // Lead with a hero card carrying the core "your setup is saved" hook —
      // the rest of the copy supports it. The day-7 AI observation, when present,
      // becomes the hero so it lands first.
      const heroBody = msg.stage === "day_7" && observation
        ? escapeHtml(observation)
        : "Your budget, categories, goals, and transaction history are all saved — resubscribe within 12 months and pick up right where you left off.";
      return {
        subject: msg.stage === "day_7" && observation
          ? `${msg.subject}: ${observation.slice(0, 60)}${observation.length > 60 ? "…" : ""}`
          : msg.subject,
        html: wrap(
          `<p style="margin:0 0 18px;font-size:16px;color:#11281F">Hi ${escapeHtml(msg.firstName)},</p>`
          + heroCard("Your progress is waiting", heroBody)
          + `<div style="margin:18px 0">${paragraphs.map((p) => `<p style="margin:0 0 12px;font-size:15px;color:#11281F;line-height:1.65">${p}</p>`).join("")}</div>`
          + `<div style="text-align:center">${btn(`${siteUrl}/app/reactivate`, `${ctaLabel} →`)}</div>`
          + `<p style="color:#5B7567;font-size:13px;margin:16px 0 0">— The Compound team</p>`,
          unsubToken ? unsubFooterDb(unsubToken, "product_updates", siteUrl) : "",
        ),
      };
    }
    case "renewal_reminder": {
      const renewDate = new Date(msg.renewsAt).toLocaleDateString("en-US", {
        month: "long", day: "numeric", year: "numeric", timeZone: "UTC",
      });
      return {
        subject: `Your Compound annual plan renews on ${renewDate}`,
        html: wrap(
          `<p>Hey ${escapeHtml(msg.firstName)},</p><p>A heads-up as promised: your <strong>Compound annual subscription</strong> automatically renews on <strong>${renewDate}</strong> for <strong>$${msg.amountUsd}</strong> (plus any applicable tax), charged to your payment method on file.</p><p>Nothing to do if you want to keep going. If not, you can cancel in one click — you'll keep access through ${renewDate} and won't be charged again.</p><p><a href="${siteUrl}/app/settings/billing" style="display:inline-block;padding:12px 20px;background:#0E5A41;color:#fff;text-decoration:none;border-radius:12px;font-weight:600">Manage or cancel my subscription</a></p>`,
        ),
      };
    }
    case "client_cancelled":
      return {
        subject: "A client's subscription has ended",
        html: wrap(
          `<p>${escapeHtml(msg.clientName)}'s subscription has ended. Their data is preserved — nothing was deleted.</p><p>Their card in your dashboard now shows a "Subscription ended" badge. If they resubscribe, your coaching connection will be restored automatically.</p><p><a href="${siteUrl}/coach" style="display:inline-block;padding:12px 20px;background:#0E5A41;color:#fff;text-decoration:none;border-radius:12px;font-weight:600">Open your dashboard</a></p>`,
          "",
          "coach",
        ),
      };
    case "client_reactivated":
      return {
        subject: "A client is back on Compound",
        html: wrap(
          `<p>Good news — ${escapeHtml(msg.clientName)} has resubscribed to Compound. Your coaching connection is active again and their saved budget setup has been restored.</p><p><a href="${siteUrl}/coach" style="display:inline-block;padding:12px 20px;background:#0E5A41;color:#fff;text-decoration:none;border-radius:12px;font-weight:600">Open your dashboard</a></p>`,
          "",
          "coach",
        ),
      };
    case "household_owner_cancelled":
      return {
        subject: "Your shared budget access is paused",
        html: wrap(
          `<p>${escapeHtml(msg.ownerName)}'s subscription has ended. Your access to the shared budget has been paused.</p><p>If they resubscribe, your access will be restored automatically. You can also start a subscription of your own any time.</p><p><a href="${siteUrl}/pricing" style="display:inline-block;padding:12px 20px;background:#0E5A41;color:#fff;text-decoration:none;border-radius:12px;font-weight:600">See plans</a></p>`,
        ),
      };
    case "household_access_restored":
      return {
        subject: "Your shared budget access is back",
        html: wrap(
          `<p>${escapeHtml(msg.ownerName)} has resubscribed to Compound — your access to the shared budget has been restored. Welcome back!</p><p><a href="${siteUrl}/app" style="display:inline-block;padding:12px 20px;background:#0E5A41;color:#fff;text-decoration:none;border-radius:12px;font-weight:600">Open your dashboard</a></p>`,
        ),
      };
    case "coach_cancelled_client_notice":
      return {
        subject: "An update about your coaching connection",
        html: wrap(
          `<p>${escapeHtml(msg.coachName)} has ended their Compound coaching subscription, so your coaching connection has been closed and they no longer have access to your financial data.</p><p><strong>Your personal budgeting data is unaffected</strong> — your Compound account, budget, and history are exactly as they were.</p><p><a href="${siteUrl}/app" style="display:inline-block;padding:12px 20px;background:#0E5A41;color:#fff;text-decoration:none;border-radius:12px;font-weight:600">Open your dashboard</a></p>`,
        ),
      };
    case "payment_failed":
      return {
        subject: "Compound: Payment failed",
        html: wrap(
          `<p style="margin:0 0 16px;font-size:15px;color:#5B7567;line-height:1.6">Your most recent payment didn't go through. Update your payment method to keep access to your account.</p>`
          + `<div style="text-align:center">${btn(`${siteUrl}/app/settings/billing`, "Update payment method")}</div>`,
        ),
      };
    case "subscription_cancelled":
      return {
        subject: "Compound: Subscription cancelled",
        html: wrap(
          `<p style="margin:0 0 16px;font-size:15px;color:#5B7567;line-height:1.6">Your subscription has been cancelled. Your data is still safe — if you'd like to come back, you can resubscribe any time.</p>`
          + `<div style="text-align:center">${btn(`${siteUrl}/pricing`, "Resubscribe")}</div>`,
        ),
      };
    case "subscription_renewed":
      return {
        subject: "Compound: Subscription renewed",
        html: wrap(
          `<p style="margin:0 0 16px;font-size:15px;color:#5B7567;line-height:1.6">Thanks for sticking with us — your subscription has renewed for another period.</p>`
          + `<div style="text-align:center">${btn(`${siteUrl}/app`, "Open dashboard")}</div>`,
        ),
      };
    case "subscription_superseded": {
      // Paddle refunds are created pending its review (sandbox auto-approves;
      // live is reviewed within a few days), so frame the refund as initiated /
      // on its way rather than already settled.
      const refundLine = msg.refundedCents > 0
        ? `We've issued a refund for the unused portion of your personal plan — <strong>$${(msg.refundedCents / 100).toFixed(2)}</strong> will be returned to your original payment method within a few days.`
        : `Your personal plan has been cancelled with no further charges.`;
      // cancelSucceeded=false → the webhook refunded but cancelImmediately
      // failed (the personal sub may still be live at Paddle, flagged for
      // manual reconciliation) — the email must not claim we cancelled it.
      // Missing field (older main worker, deploy skew) = success copy.
      if (msg.cancelSucceeded === false) {
        const failRefundLine = msg.refundedCents > 0
          ? `We've issued a refund for the unused portion — <strong>$${(msg.refundedCents / 100).toFixed(2)}</strong> will be returned to your original payment method within a few days. `
          : "";
        return {
          subject: "Compound: Your coaching plan now includes the app",
          html: wrap(
            `<p style="margin:0 0 16px;font-size:15px;color:#5B7567;line-height:1.6">Your Compound for Coaches plan includes full access to the budgeting app, so your separate personal subscription is no longer needed. ${failRefundLine}We couldn't cancel the personal subscription automatically — we're on it, and you can also cancel it yourself anytime from billing settings so you're not billed twice.</p>`
            + `<p style="margin:0 0 16px;font-size:15px;color:#5B7567;line-height:1.6">Nothing changes about your access — you keep every feature through your coaching plan.</p>`
            + `<div style="text-align:center">${btn(`${siteUrl}/app/settings/billing`, "Review billing settings")}</div>`,
            "",
            "coach",
          ),
        };
      }
      return {
        subject: "Compound: Your coaching plan now includes the app",
        html: wrap(
          `<p style="margin:0 0 16px;font-size:15px;color:#5B7567;line-height:1.6">Your Compound for Coaches plan includes full access to the budgeting app, so we've cancelled your separate personal subscription to avoid billing you twice. ${refundLine}</p>`
          + `<p style="margin:0 0 16px;font-size:15px;color:#5B7567;line-height:1.6">Nothing changes about your access — you keep every feature through your coaching plan.</p>`
          + `<div style="text-align:center">${btn(`${siteUrl}/app`, "Open dashboard")}</div>`,
          "",
          "coach",
        ),
      };
    }
    case "trial_ending": {
      const dateStr = msg.trialEndsAt
        ? new Date(msg.trialEndsAt).toLocaleDateString("en-US", {
            weekday: "long", month: "long", day: "numeric", timeZone: msg.timezone || "UTC",
          })
        : "soon";
      return {
        subject: `Your Compound trial ends ${dateStr}`,
        html: wrap(
          `<p style="margin:0 0 16px;font-size:15px;color:#5B7567;line-height:1.6">Your free trial ends on <strong>${escapeHtml(dateStr)}</strong>. Subscribe before then to keep your budget and connected accounts active — everything you've set up is saved either way.</p>`
          + `<div style="text-align:center">${btn(`${siteUrl}/app/settings/billing`, "Choose your plan")}</div>`,
        ),
      };
    }
    case "trial_email": {
      // Card-FREE local trial (2026-07-07): no card on file, nothing charges
      // automatically — these are "choose a plan to keep access" nudges, and
      // day 7 confirms the trial ended with the setup saved.
      const ctaUrl = `${siteUrl}/app/settings/billing`;
      const ctaLabel = msg.stage === "day_7" ? "Choose your plan" : "Keep my access";
      const body = msg.stage === "day_4"
        ? `Three days left in your free trial. Subscribe before it ends to keep your budget and connected accounts active — no interruption, no starting over.`
        : msg.stage === "day_6"
        ? `Your free trial ends tomorrow. Subscribe today to keep your access — your budget and accounts are set up and ready to keep working for you.`
        : `Your free trial has ended, but everything you set up is saved. Choose a plan to pick up right where you left off.`;
      return {
        subject: msg.subject,
        html: wrap(`<p>Hey ${escapeHtml(msg.firstName)},</p><p>${body}</p><p><a href="${ctaUrl}" style="display:inline-block;padding:12px 20px;background:#0E5A41;color:#fff;text-decoration:none;border-radius:12px;font-weight:600">${ctaLabel}</a></p>`),
      };
    }
    case "wrapped":
      return {
        subject: `Your ${msg.year} Wrapped is ready 🎁`,
        html: wrap(
          `<p>Hey ${escapeHtml(msg.firstName)},</p>`
          + heroCard(
              `Your ${msg.year}, Compounded`,
              "A year of small money decisions, added up — months on budget, debt paid down, goals hit, and how far your net worth moved.",
              "🎁",
            )
          + `<div style="text-align:center;margin-top:18px">${btn(`${siteUrl}/app/wrapped`, "Open my Wrapped →")}</div>`
          + `<p style="margin:20px 0 0;font-size:13px;color:#5B7567;line-height:1.6;text-align:center">There's a share card too — it shows your milestones, never your balances, unless you say otherwise.</p>`,
          unsubFooter(msg.unsubToken, "wins", siteUrl),
        ),
      };
    case "onboarding_nudge":
      return {
        subject: "Your budget is almost ready",
        html: wrap(
          `<p>Hey ${escapeHtml(msg.firstName)},</p>`
          + `<p style="margin:0 0 16px;font-size:15px;color:#5B7567;line-height:1.6">You started setting up your budget but didn't quite finish — everything you entered is saved, and you're only a few minutes from a working plan for your money.</p>`
          + `<div style="text-align:center">${btn(`${siteUrl}/app`, "Pick up where you left off")}</div>`,
        ),
      };
    case "coach_nurture": {
      // Body copy lives in lib/email/templates/coach-nurture.ts (dependency-
      // free — safe to import here, unlike the full monthly-report template).
      // Unknown step (deploy skew / bad producer) → empty body → the caller's
      // established email_no_body skip path, never a throw into the DLQ.
      const { renderCoachNurtureEmail } = await import("@/lib/email/templates/coach-nurture");
      const calendlyUrl = (env.NEXT_PUBLIC_CALENDLY_URL ?? "").trim() || `${siteUrl}/coaches`;
      const rendered = renderCoachNurtureEmail(msg.step, {
        firstName: (msg.firstName ?? "").trim() || "there",
        siteUrl,
        calendlyUrl,
      });
      if (!rendered) {
        log.warn("coach_nurture_unknown_step", { step: msg.step });
        return { subject: "", html: "" };
      }
      return {
        subject: rendered.subject,
        html: wrap(rendered.bodyHtml, unsubFooterDb(msg.unsubToken, "coach_nurture", siteUrl), "coach"),
      };
    }
    case "coach_reengagement": {
      // Body copy lives in lib/email/templates/coach-reengagement.ts
      // (dependency-free — safe to import here, like coach-nurture). Unknown
      // step (deploy skew / bad producer) → empty body → the caller's
      // established email_no_body skip path, never a throw into the DLQ.
      const { renderCoachReengagementEmail } = await import("@/lib/email/templates/coach-reengagement");
      const calendlyUrl = (env.NEXT_PUBLIC_CALENDLY_URL ?? "").trim() || `${siteUrl}/coaches`;
      const rendered = renderCoachReengagementEmail(msg.step, {
        firstName: (msg.firstName ?? "").trim() || "there",
        siteUrl,
        calendlyUrl,
      });
      if (!rendered) {
        log.warn("coach_reengagement_unknown_step", { step: msg.step });
        return { subject: "", html: "" };
      }
      return {
        subject: rendered.subject,
        html: wrap(rendered.bodyHtml, unsubFooterDb(msg.unsubToken, "coach_reengagement", siteUrl), "coach"),
      };
    }
    case "activation_nudge": {
      // Body copy lives in lib/email/templates/activation-drip.ts (dependency-
      // free — safe to import here, like coach-nurture). Unknown step (deploy
      // skew / bad producer) → empty body → the caller's established
      // email_no_body skip path, never a throw into the DLQ. The unsub footer
      // is the same product_updates channel winback uses (the caller already
      // resolved the profiles token via USER_DRIP_TYPES).
      const { renderActivationDripEmail } = await import("@/lib/email/templates/activation-drip");
      const rendered = renderActivationDripEmail(msg.step, {
        firstName: (msg.firstName ?? "").trim() || "there",
        siteUrl,
      });
      if (!rendered) {
        log.warn("activation_nudge_unknown_step", { step: msg.step });
        return { subject: "", html: "" };
      }
      return {
        subject: rendered.subject,
        html: wrap(
          rendered.bodyHtml,
          unsubToken ? unsubFooterDb(unsubToken, "product_updates", siteUrl) : "",
        ),
      };
    }
    case "coach_onboarding": {
      // Body copy lives in lib/email/templates/coach-funnel.ts (its only
      // import is the dependency-free lib/coach/plans.ts — safe here, like
      // coach-nurture). Unknown step (deploy skew / bad producer) → empty
      // body → the caller's established email_no_body skip path, never a
      // throw into the DLQ. Unsub footer = the same product_updates channel
      // (the caller already resolved the profiles token via USER_DRIP_TYPES).
      const { renderCoachOnboardingEmail } = await import("@/lib/email/templates/coach-funnel");
      const rendered = renderCoachOnboardingEmail(msg.step, {
        firstName: (msg.firstName ?? "").trim() || "there",
        siteUrl,
        plan: msg.plan,
      });
      if (!rendered) {
        log.warn("coach_onboarding_unknown_step", { step: msg.step });
        return { subject: "", html: "" };
      }
      return {
        subject: rendered.subject,
        html: wrap(
          rendered.bodyHtml,
          unsubToken ? unsubFooterDb(unsubToken, "product_updates", siteUrl) : "",
          "coach",
        ),
      };
    }
    case "coach_plan_recovery": {
      const { renderCoachPlanRecoveryEmail } = await import("@/lib/email/templates/coach-funnel");
      const rendered = renderCoachPlanRecoveryEmail({
        firstName: (msg.firstName ?? "").trim() || "there",
        siteUrl,
      });
      return {
        subject: rendered.subject,
        html: wrap(
          rendered.bodyHtml,
          unsubToken ? unsubFooterDb(unsubToken, "product_updates", siteUrl) : "",
          "coach",
        ),
      };
    }
    case "coach_seat_utilization": {
      const { renderCoachSeatUtilizationEmail } = await import("@/lib/email/templates/coach-funnel");
      const rendered = renderCoachSeatUtilizationEmail({
        firstName:   (msg.firstName ?? "").trim() || "there",
        siteUrl,
        unusedSeats: msg.unusedSeats,
        plan:        msg.plan,
      });
      return {
        subject: rendered.subject,
        html: wrap(
          rendered.bodyHtml,
          unsubToken ? unsubFooterDb(unsubToken, "product_updates", siteUrl) : "",
          "coach",
        ),
      };
    }
    case "plus_upsell": {
      // Body copy lives in lib/email/templates/plus-upsell.ts (import-light —
      // pricing constants only, safe here like coach-funnel). Unknown angle
      // (deploy skew / bad producer) → empty body → the caller's established
      // email_no_body skip path, never a throw into the DLQ. Unsub footer =
      // the same product_updates channel (the caller already resolved the
      // profiles token via USER_DRIP_TYPES).
      const { renderPlusUpsellEmail } = await import("@/lib/email/templates/plus-upsell");
      const rendered = renderPlusUpsellEmail(msg.angle, {
        firstName: (msg.firstName ?? "").trim() || "there",
        siteUrl,
      });
      if (!rendered) {
        log.warn("plus_upsell_unknown_angle", { angle: msg.angle });
        return { subject: "", html: "" };
      }
      return {
        subject: rendered.subject,
        html: wrap(
          rendered.bodyHtml,
          unsubToken ? unsubFooterDb(unsubToken, "product_updates", siteUrl) : "",
        ),
      };
    }
    case "annual_switch": {
      // Body copy lives in lib/email/templates/annual-switch.ts (import-light
      // — pricing constants only). An unknown tier renders the Base copy
      // inside the template (deploy-skew rule), so this case always renders.
      const { renderAnnualSwitchEmail } = await import("@/lib/email/templates/annual-switch");
      const rendered = renderAnnualSwitchEmail({
        firstName: (msg.firstName ?? "").trim() || "there",
        siteUrl,
        tier:      msg.tier,
      });
      return {
        subject: rendered.subject,
        html: wrap(
          rendered.bodyHtml,
          unsubToken ? unsubFooterDb(unsubToken, "product_updates", siteUrl) : "",
        ),
      };
    }
    case "coach_directory_nudge": {
      // Body copy lives in lib/email/templates/coach-directory-nudge.ts
      // (dependency-free). The render input is firstName/siteUrl ONLY — the
      // supportive-tone contract forbids the user's categories or amounts in
      // this email, so the payload cannot even carry them.
      const { renderCoachDirectoryNudgeEmail } = await import("@/lib/email/templates/coach-directory-nudge");
      const rendered = renderCoachDirectoryNudgeEmail({
        firstName: (msg.firstName ?? "").trim() || "there",
        siteUrl,
      });
      return {
        subject: rendered.subject,
        html: wrap(
          rendered.bodyHtml,
          unsubToken ? unsubFooterDb(unsubToken, "product_updates", siteUrl) : "",
        ),
      };
    }
    case "household_invite_reminder": {
      const expiresStr = new Date(msg.expiresAt).toLocaleDateString("en-US", {
        weekday: "long", month: "long", day: "numeric", timeZone: "UTC",
      });
      const inviteUrl = `${siteUrl}/signup?household_invite=${msg.token}`;
      return {
        subject: `Reminder: ${msg.ownerName} invited you to their household on Compound`,
        html: wrap(
          `<p style="margin:0 0 16px;font-size:15px;color:#5B7567;line-height:1.6">${escapeHtml(msg.ownerName)} invited you to share their household on Compound — one budget, both of you on the same financial page. The invitation expires <strong>${escapeHtml(expiresStr)}</strong>.</p>`
          + `<div style="text-align:center">${btn(inviteUrl, "Accept invitation →")}</div>`
          + `<p style="margin:20px 0 0;font-size:12px;color:#A8B5AF;text-align:center;line-height:1.6">This fresh link replaces the one in the original email. If you weren't expecting this, you can safely ignore it — the invitation simply expires.</p>`,
        ),
      };
    }
    default: {
      // Deploy-skew guard: the MAIN worker always deploys before the consumer,
      // so a brand-new email type can reach an old consumer bundle. Unknown
      // types must NOT throw (that retries the message into the DLQ) — log and
      // return an empty body so the caller takes the existing `email_no_body`
      // skip path (ack + metric, no send).
      const unknownType = (msg as { type?: string }).type ?? "unknown";
      log.warn("email_unknown_type", { type: unknownType });
      return { subject: "", html: "" };
    }
  }
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
}

function unsubFooter(token: string, type: string, siteUrl: string): string {
  const url = `${siteUrl}/api/notifications/unsubscribe?token=${encodeURIComponent(token)}&type=${type}`;
  return `<p style="margin-top:24px;color:#5B7567;font-size:12px;text-align:center"><a href="${url}" style="color:#5B7567">Unsubscribe from these emails</a></p>`;
}

function unsubFooterDb(token: string, channel: string, siteUrl: string): string {
  const url = `${siteUrl}/unsubscribe?token=${encodeURIComponent(token)}&channel=${channel}`;
  return `<p style="margin-top:24px;color:#5B7567;font-size:12px;text-align:center"><a href="${url}" style="color:#5B7567">Unsubscribe from these emails</a></p>`;
}

// ── Notification HTTP handlers ──────────────────────────────────────────────

/**
 * Verify a short-lived JWT and upgrade the request to a WebSocket against
 * the user's NotificationHub DO. The DO holds the socket using the
 * hibernation API so idle connections cost ~$0.
 */
// Cached remote JWKS resolver for the project's asymmetric (ES256) signing
// keys. createRemoteJWKSet caches the key set in module memory and refetches
// only when it encounters an unknown `kid`, so this stays effectively local.
let consumerJwks: JWTVerifyGetKey | null = null;
function getConsumerJwks(env: ConsumerEnv): JWTVerifyGetKey {
  if (!consumerJwks) {
    const base = env.NEXT_PUBLIC_SUPABASE_URL.replace(/\/$/, "");
    consumerJwks = createRemoteJWKSet(new URL(`${base}/auth/v1/.well-known/jwks.json`));
  }
  return consumerJwks;
}

async function handleWsUpgrade(
  request: Request,
  env: ConsumerEnv,
  url: URL,
): Promise<Response> {
  const token = url.searchParams.get("token");
  if (!token) return new Response("missing token", { status: 401 });

  let userId: string;
  try {
    // Current Supabase sessions are signed with asymmetric ES256 keys
    // (published via JWKS); fall back to the legacy HS256 shared secret for
    // un-migrated projects / old tokens. Mirrors lib/auth/jwt-fast.ts.
    let sub: unknown;
    try {
      const { payload } = await jwtVerify(token, getConsumerJwks(env), {
        algorithms: ["ES256", "RS256"],
      });
      sub = payload.sub;
    } catch {
      const key = new TextEncoder().encode(env.SUPABASE_JWT_SECRET);
      const { payload } = await jwtVerify(token, key, { algorithms: ["HS256"] });
      sub = payload.sub;
    }
    if (typeof sub !== "string") throw new Error("no sub");
    userId = sub;
  } catch {
    return new Response("invalid token", { status: 401 });
  }

  const id = env.NOTIFICATION_HUB.idFromName(userId);
  const stub = env.NOTIFICATION_HUB.get(id);
  // Forward the original Request so the DO sees the Upgrade header. We
  // rewrite the URL path so the DO's switch matches `/connect`. The double
  // cast bridges lib.dom Request/Response and workers-types' variants —
  // they're structurally compatible at runtime; the lib.dom Headers just
  // declares an extra `getSetCookie` method we never call.
  const forwarded = new Request("https://do/connect", request as unknown as RequestInit);
  try {
    const res = await stub.fetch(forwarded as unknown as Parameters<typeof stub.fetch>[0]);
    return res as unknown as Response;
  } catch (err) {
    // A deploy restarts every DO; upgrades in flight during the restart die
    // with "internal error; reference = …". That's a retry, not an incident —
    // 503 tells the client's reconnect loop to try again instead of the
    // exception surfacing as an unhandled Sentry error (2026-07-15 burst).
    log.warn("ws_upgrade_do_unavailable", { err: String(err) });
    return new Response("hub unavailable, retry", { status: 503, headers: { "Retry-After": "3" } });
  }
}

/**
 * Receipt-extraction executor (2026-07-15d) — the main worker's OpenNext
 * route handlers can't reliably keep post-response work alive, so it
 * DISPATCHES here (lib/transactions/receipt-extract.ts
 * dispatchReceiptExtraction) and THIS worker runs the full ladder under a
 * dependable ctx.waitUntil. Auth: x-jobs-secret. Responds 202 immediately.
 * CONSUMER_WORKER_URL isn't a var on this worker, so the PDF text hop
 * self-targets via the request origin.
 */
async function handleRunReceiptExtract(
  request: Request,
  env: ConsumerEnv,
): Promise<Response> {
  const secret = request.headers.get("x-jobs-secret");
  if (!jobsSecretEq(secret, env.JOBS_TRIGGER_SECRET)) {
    return new Response(null, { status: 404 });
  }
  const body = await request.json().catch(() => null) as {
    attachmentId?: string; r2Key?: string; contentType?: string;
    uploaderId?: string; txnOwnerId?: string;
    categories?: { id: string; name: string; icon: string; color: string; is_income: boolean }[];
    table?: "transaction_attachments" | "receipt_inbox";
  } | null;
  if (!body?.attachmentId || !body.r2Key?.startsWith("receipts/") || !body.contentType || !body.uploaderId || !body.txnOwnerId) {
    return new Response("bad body", { status: 400 });
  }
  // Enqueue, don't waitUntil: the full ladder (PDF text + raster + vision,
  // up to ~75s wall) outlives the post-response waitUntil window — the
  // runtime killed it silently mid-run, leaving rows stuck 'pending' with
  // no status write and no log (2026-07-15). The fanout consumer gets
  // minutes of budget per message plus retries + DLQ for free.
  const msg: import("@/schemas/domain/fanout-queue").FanoutQueueMessage = {
    kind:         "receipt_extract",
    attachmentId: body.attachmentId,
    r2Key:        body.r2Key,
    contentType:  body.contentType,
    uploaderId:   body.uploaderId,
    txnOwnerId:   body.txnOwnerId,
    categories:   body.categories ?? [],
    table:        body.table ?? "transaction_attachments",
  };
  await env.FANOUT_QUEUE.send(msg);
  return new Response(JSON.stringify({ ok: true }), { status: 202, headers: { "Content-Type": "application/json" } });
}

/**
 * Internal PDF text extraction (2026-07-15) — the pdf.js build (`unpdf`) is
 * too heavy for the MAIN worker (bundling it blew the 10 MiB script limit
 * and silently failed two deploys), so the receipt pipeline's digital-PDF
 * path calls THIS worker instead: main reads nothing, we pull the object
 * from the private bucket and return its text layer. Auth: the same
 * x-jobs-secret channel as /__notify-internal. Body: { r2Key } (must be
 * under receipts/ — this endpoint reads no other namespace). Returns
 * { text } (trimmed, capped 8k) or { text: null } when there's no
 * meaningful text layer (scanned PDF).
 */
// Layout-aware PDF text now lives in ./pdf-text (shared by the HTTP endpoint
// below and the receipt_extract fanout handler — a Worker cannot fetch its
// own hostname, so in-process work imports the function directly).

async function handleExtractPdfText(request: Request, env: ConsumerEnv): Promise<Response> {
  const secret = request.headers.get("x-jobs-secret");
  if (!jobsSecretEq(secret, env.JOBS_TRIGGER_SECRET)) {
    return new Response(null, { status: 404 });
  }
  const body = await request.json().catch(() => null) as { r2Key?: string } | null;
  const r2Key = body?.r2Key;
  if (!r2Key || !r2Key.startsWith("receipts/")) {
    return new Response(JSON.stringify({ error: "bad r2Key" }), { status: 400 });
  }
  const bucket = env.R2_PRIVATE;
  if (!bucket) return new Response(JSON.stringify({ error: "no bucket" }), { status: 500 });
  try {
    const obj = await bucket.get(r2Key);
    if (!obj) return new Response(JSON.stringify({ text: null }), { status: 200 });
    const bytes = new Uint8Array(await obj.arrayBuffer());

    const text = await extractPdfTextLines(bytes);
    return new Response(
      JSON.stringify({ text }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  } catch (err) {
    log.error("extract_pdf_text_failed", { err: String(err) });
    return new Response(JSON.stringify({ text: null, error: "extract_failed" }), { status: 200 });
  }
}

/** Constant-time compare for the internal `x-jobs-secret` shared secret —
 *  avoids a timing oracle that a plain `!==` would expose. Mirrors the main
 *  worker's timingSafeEqual gate in lib/queue/auth.ts. */
function jobsSecretEq(presented: string | null, expected: string | undefined): boolean {
  if (!presented || !expected || presented.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < presented.length; i++) diff |= presented.charCodeAt(i) ^ expected.charCodeAt(i);
  return diff === 0;
}

/**
 * Internal push endpoint — called by lib/notifications.notify() on the
 * main app worker. Auth is a shared secret; payload routes into the right
 * NotificationHub DO. Idempotent: a duplicate push just broadcasts twice
 * which the client de-dupes on `id`.
 */
async function handleInternalPush(request: Request, env: ConsumerEnv, ctx: ExecutionContext): Promise<Response> {
  const secret = request.headers.get("x-jobs-secret");
  if (!jobsSecretEq(secret, env.JOBS_TRIGGER_SECRET)) {
    return new Response(null, { status: 404 });
  }
  const body = await request.json().catch(() => null) as {
    userId?: string;
    notification?: NotificationForPush;
    invalidate?: { tables: string[] };
    sessionNav?: { path: string; coachName: string | null };
  } | null;
  if (!body?.userId || (!body.notification && !body.invalidate && !body.sessionNav)) {
    return new Response("bad body", { status: 400 });
  }

  const id = env.NOTIFICATION_HUB.idFromName(body.userId);
  const stub = env.NOTIFICATION_HUB.get(id);

  // Three push shapes:
  //   • notification → DO /push        → broadcast `{type:"notification", payload}`
  //   • invalidate   → DO /invalidate  → broadcast `{type:"invalidate", payload}`
  //   • sessionNav   → DO /session-nav → broadcast `{type:"session_nav", payload}`
  const path = body.notification ? "/push" : body.sessionNav ? "/session-nav" : "/invalidate";
  const payload = body.notification
    ? { notification: body.notification }
    : body.sessionNav
      ? { sessionNav: body.sessionNav }
      : { invalidate: body.invalidate };
  const res = await stub.fetch(`https://do${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  });

  // Web Push fan-out to CLOSED tabs. Only for the `notification` shape (live-UI
  // `invalidate` events have no user-facing message). Runs in waitUntil so the
  // crypto + push-service round-trips never delay the 200 back to the main
  // worker, which already called us inside its own waitUntil. Best-effort: a
  // VAPID misconfig or push outage must never fail the notify() write.
  // Web Push fan-out to CLOSED tabs (the DO broadcast above reached open ones).
  // Shared helper applies the VAPID gating; runs in waitUntil so the crypto +
  // push round-trips never delay the 200 back to the main worker.
  if (body.notification) {
    const n = body.notification;
    const userId = body.userId;
    ctx.waitUntil((async () => {
      try {
        const { maybeWebPush } = await import("./push-delivery");
        await maybeWebPush(env, userId, {
          id:        typeof n.id === "string" ? n.id : crypto.randomUUID(),
          type:      n.type ?? "system",
          title:     n.title,
          body:      n.body ?? null,
          actionUrl: n.action_url ?? null,
        });
      } catch (err) {
        log.warn("web_push_fanout_failed", { userId, err: err instanceof Error ? err.message : String(err) });
      }
    })());
  }

  return res as unknown as Response;
}

// Minimal shape of the notification payload we read for Web Push.
interface NotificationForPush {
  id?:         string;
  type?:       string;
  title:       string;
  body?:       string | null;
  action_url?: string | null;
}

// ── Sentry forward — receives warn/error from the main worker ────────────────
//
// The main worker (Next.js via OpenNext) can't bundle @sentry/nextjs because
// its transitive @sentry/node + @opentelemetry/* deps require Node-only
// modules (os, util, perf_hooks, ...). Instead, lib/log.ts on the main worker
// POSTs structured errors here over the CONSUMER service binding, and we
// re-emit them through the @sentry/cloudflare client that withSentry has
// already initialised in THIS worker. Events get tagged `worker: "main"` so
// the Sentry UI can still split them.
//
// Auth: shared JOBS_TRIGGER_SECRET. Unauthorised calls 404 (no enumerable
// route). Body shape (validated, ignored on mismatch):
//   { level: "warn"|"error", event: string, fields?: object,
//     err?: { name, msg, stack? } }
//
// Failures here are silent — losing one error event must never cascade.

interface SentryForwardBody {
  event:  string;
  fields?: Record<string, unknown>;
  err:    { name?: string; msg?: string; stack?: string };
}

async function handleSentryForward(request: Request, env: ConsumerEnv): Promise<Response> {
  const secret = request.headers.get("x-jobs-secret");
  if (!jobsSecretEq(secret, env.JOBS_TRIGGER_SECRET)) {
    return new Response(null, { status: 404 });
  }

  let body: SentryForwardBody | null = null;
  try { body = (await request.json()) as SentryForwardBody; } catch { return new Response("bad body", { status: 400 }); }
  if (!body || typeof body.event !== "string" || !body.err) {
    return new Response("bad body", { status: 400 });
  }

  try {
    const Sentry = await import("@sentry/cloudflare") as typeof import("@sentry/cloudflare");

    const tags: Record<string, string> = { evt: body.event, source_worker: "main" };
    const mod = body.fields && typeof body.fields.module === "string" ? body.fields.module : undefined;
    if (mod) tags.module = mod;
    const uid = body.fields && typeof body.fields.userId === "string" ? body.fields.userId : undefined;
    const user = uid ? { id: uid } : undefined;
    // Explicit grouping key forwarded from the main worker (Gap 7) — e.g.
    // ['ai_summary_failure', method] groups AI failures per budget method.
    const rawFp = body.fields?.fingerprint;
    const fingerprint = Array.isArray(rawFp) && rawFp.every((f) => typeof f === "string")
      ? (rawFp as string[])
      : undefined;

    // Without this, Sentry's "Request" section defaults to the request THIS
    // handler received — the internal /__sentry-forward POST — which reads
    // as if every forwarded error happened on a host literally named
    // "consumer". Reconstruct the real inbound request the main worker was
    // serving (path/routePath come from Next's onRequestError, see
    // instrumentation.ts) so the issue points at the actual failing page.
    const path = body.fields && typeof body.fields.path === "string" ? body.fields.path : undefined;
    const method = body.fields && typeof body.fields.method === "string" ? body.fields.method : undefined;
    const routePath = body.fields && typeof body.fields.routePath === "string" ? body.fields.routePath : undefined;
    const normalizedRequest = path
      ? { url: `https://main${path}`, method: method ?? "GET" }
      : undefined;

    const synth = new Error(body.err.msg ?? body.event);
    synth.name  = body.err.name ?? "Error";
    if (body.err.stack) synth.stack = body.err.stack;
    // digest survives redaction on the main worker (instrumentation.ts pulls
    // it out before lib/log.ts's redact() collapses the Error to {name,msg})
    // — it's the only pointer back to Next's masked production RSC error.
    const digest = body.fields && typeof body.fields.digest === "string" ? body.fields.digest : undefined;
    if (digest) tags.digest = digest;
    if (routePath) tags.routePath = routePath;

    Sentry.captureException(synth, (scope) => {
      scope.setLevel("error");
      scope.setTags(tags);
      scope.setExtras(body.fields ?? {});
      if (user) scope.setUser(user);
      if (fingerprint) scope.setFingerprint(fingerprint);
      // Same mechanism @sentry/cloudflare's withSentry uses to populate the
      // Request section from a real inbound request (scope-utils.js) — here
      // fed from the main worker's original request instead of this
      // handler's own /__sentry-forward POST.
      if (normalizedRequest) scope.setSDKProcessingMetadata({ normalizedRequest });
      return scope;
    });
  } catch (err) {
    log.warn("sentry_forward_failed", { evt: body.event, err: err instanceof Error ? err.message : String(err) });
  }

  return new Response(null, { status: 204 });
}

// ── Helpers ──────────────────────────────────────────────────────────────────

async function writeAudit(
  env: ConsumerEnv,
  userId: string | null,
  action: string,
  metadata: Record<string, unknown>,
): Promise<void> {
  // Use the shared hash-chain writer so consumer-emitted rows
  // (plaid_sync_*, queue lifecycle) participate in the tamper-evident
  // chain like every other audit row. The earlier raw INSERT left
  // prev_hash + row_hash NULL, breaking the chain whenever a sync ran.
  try {
    const { insertAuditRowWithEnv } = await import("@/lib/audit-core");
    await insertAuditRowWithEnv(env.DB_AUDIT, {
      userId,
      action,
      success: !/(failed|error|dead_letter)/i.test(action),
      metadata,
    });
  } catch {
    /* never block on audit */
  }
}

// ── Dead-letter queue consumer ───────────────────────────────────────────────
//
// Every primary queue sets `dead_letter_queue: compound-dlq[-dev]` in
// wrangler.consumer.jsonc, so a message that exhausts its max_retries lands
// here instead of being silently dropped (the pre-2026-06-10 behavior — a
// lost email/fanout message left no trace at all). The handler:
//   1. logs at error level (log.error → Sentry via the captureException path)
//   2. writes a `queue_message_dead_lettered` audit row carrying the full
//      payload, so the message can be replayed by hand
//      (`wrangler queues ... send` or re-invoking the relevant lib helper)
//   3. emits a `queue.dead_letter` metric for the admin dashboard
// Always acks — a DLQ message has already failed 3 deliveries; retrying the
// bookkeeping would only re-trip whatever broke it.

/** Best-effort guess at which primary queue a dead-lettered payload came from
 *  (Cloudflare doesn't stamp the source queue on DLQ messages). */
function inferDeadLetterSource(body: unknown): string {
  if (!body || typeof body !== "object") return "unknown";
  const b = body as Record<string, unknown>;
  if (typeof b.eventId === "string" && typeof b.rawPayload === "string") return "billing";
  if (typeof b.jobId === "string" && typeof b.plaidItemId === "string") return "sync-trigger";
  if (typeof b.itemId === "string") return "plaid";
  if (typeof b.type === "string") return "email";
  if (typeof b.kind === "string") return "fanout";
  return "unknown";
}

async function handleDeadLetterBatch(
  batch: MessageBatch<unknown>,
  env:   ConsumerEnv,
): Promise<void> {
  for (const message of batch.messages) {
    const source = inferDeadLetterSource(message.body);
    log.error("queue_message_dead_lettered", {
      source,
      messageId: message.id,
      attempts:  message.attempts,
      body:      message.body,
    });
    writeMetric(env, "queue.dead_letter", { label1: source });
    const userId =
      message.body && typeof message.body === "object" && typeof (message.body as Record<string, unknown>).userId === "string"
        ? ((message.body as Record<string, unknown>).userId as string)
        : null;
    await writeAudit(env, userId, "queue_message_dead_lettered", {
      source,
      messageId: message.id,
      attempts:  message.attempts,
      payload:   message.body,
    });
    message.ack();
  }
}

// ── Sync-trigger queue consumer ──────────────────────────────────────────────
//
// The producer (lib/queue/sync-queue.enqueueSync) writes the authoritative
// row to D1 first, then sends a tiny { jobId, plaidItemId } payload here as
// a wake signal. The handler doesn't need to read any individual message —
// one call to /api/jobs/process drains every claimable row in the D1 table,
// so a 50-message batch collapses to a single drain cycle.
//
// Batch-level retry: if the drain HTTP call fails, retry the whole batch so
// the next attempt re-fires the drain. Individual messages are otherwise
// always acked because their payload is informational — no message-specific
// work is lost if a sibling fails.

async function handleSyncTriggerBatch(
  batch: MessageBatch<SyncTriggerQueueMessage>,
  env:   ConsumerEnv,
): Promise<void> {
  if (!env.MAIN_APP || !env.JOBS_TRIGGER_SECRET) {
    log.warn("sync_trigger_skipped", { reason: "missing MAIN_APP or JOBS_TRIGGER_SECRET" });
    for (const m of batch.messages) m.ack();
    return;
  }

  try {
    const res = await env.MAIN_APP.fetch("https://make-it-compound/api/jobs/process?max=20", {
      method:  "POST",
      headers: { Authorization: `Bearer ${env.JOBS_TRIGGER_SECRET}` },
    });
    if (!res.ok) {
      log.error("sync_trigger_drain_failed", { status: res.status, body: await res.text() });
      // Retry the whole batch — CF exponential backoff handles the cadence.
      for (const m of batch.messages) m.retry();
      return;
    }
    for (const m of batch.messages) m.ack();
  } catch (err) {
    log.error("sync_trigger_drain_threw", { err });
    for (const m of batch.messages) m.retry();
  }
}
