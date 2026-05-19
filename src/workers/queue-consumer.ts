/**
 * Compound Queue consumer worker.
 *
 * Hosts the consumers for `compound-plaid-queue`, `compound-stripe-queue`,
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
  KVNamespace,
  MessageBatch,
  Queue,
  Ai,
  VectorizeIndex,
  R2Bucket,
  ScheduledController,
  ExecutionContext,
} from "@cloudflare/workers-types";
import { runDailyCron } from "./cron/daily";
import { runStaleItemDetector } from "./cron/stale-items";

interface ConsumerEnv {
  DB_CORE: D1Database;
  DB_LEDGER: D1Database;
  DB_AUDIT: D1Database;
  DB_SESSIONS: D1Database;
  KV_CACHE: KVNamespace;
  PLAID_QUEUE: Queue<unknown>;
  STRIPE_QUEUE: Queue<unknown>;
  EMAIL_QUEUE: Queue<unknown>;
  R2: R2Bucket;
  AI: Ai;
  VECTORIZE: VectorizeIndex;
  // Vars
  CLOUDFLARE_ACCOUNT_ID: string;
  DB_CORE_ID: string;
  DB_LEDGER_ID: string;
  DB_AUDIT_ID: string;
  DB_SESSIONS_ID: string;
  // Secrets
  PLAID_CLIENT_ID: string;
  PLAID_SECRET: string;
  PLAID_ENV: string;
  PLAID_WEBHOOK_SECRET: string;
  STRIPE_SECRET_KEY: string;
  STRIPE_WEBHOOK_SECRET: string;
  DATA_ENCRYPTION_KEY: string;
  RESEND_API_KEY: string;
  CLOUDFLARE_API_TOKEN?: string;
  ADMIN_ALERT_EMAIL?: string;
}

// ── Message shapes ───────────────────────────────────────────────────────────

interface PlaidQueueMessage {
  webhookType: string;
  webhookCode: string;
  itemId: string;
  webhookEventId?: string;
  receivedAt: string;
}

interface StripeQueueMessage {
  eventId: string;
  eventType: string;
  rawPayload: string;
  receivedAt: string;
}

type EmailQueueMessage =
  | { type: "reauth_required"; userId: string; email: string; institution: string }
  | { type: "bank_disconnect_warning"; userId: string; email: string; daysUntilDisconnect: number }
  | { type: "bank_disconnected_inactive"; userId: string; email: string }
  | { type: "reengage"; userId: string; email: string };

// ── Top-level worker ─────────────────────────────────────────────────────────

export default {
  /**
   * Cloudflare Queues calls `queue` once per batch. The queue name on the
   * batch tells us which consumer to dispatch to.
   */
  async queue(
    batch: MessageBatch<unknown>,
    env: ConsumerEnv,
  ): Promise<void> {
    switch (batch.queue) {
      case "compound-plaid-queue":
        await handlePlaidBatch(batch as MessageBatch<PlaidQueueMessage>, env);
        return;
      case "compound-stripe-queue":
        await handleStripeBatch(batch as MessageBatch<StripeQueueMessage>, env);
        return;
      case "compound-email-queue":
        await handleEmailBatch(batch as MessageBatch<EmailQueueMessage>, env);
        return;
      default:
        // Unknown queue name — ack everything so we don't dead-letter
        // messages from a typo in wrangler config.
        for (const m of batch.messages) m.ack();
        console.error(`[queue-consumer] unknown queue: ${batch.queue}`);
    }
  },

  /**
   * Scheduled handler — fires on cron triggers from wrangler.consumer.jsonc.
   * Cloudflare passes the cron expression in `controller.cron` so we can
   * dispatch by which trigger fired.
   *
   *   "0 2 * * *"   → daily 02:00 UTC — D1 size / R2 archive / Vectorize quota
   *   "0 3 * * 1"   → Mondays 03:00 UTC — stale-Plaid-Item detector
   */
  async scheduled(
    controller: ScheduledController,
    env: ConsumerEnv,
    ctx: ExecutionContext,
  ): Promise<void> {
    switch (controller.cron) {
      case "0 2 * * *":
        ctx.waitUntil(runDailyCron(env));
        return;
      case "0 3 * * 1":
        ctx.waitUntil(runStaleItemDetector(env));
        return;
      default:
        console.warn(`[consumer/scheduled] unknown cron pattern: ${controller.cron}`);
    }
  },
};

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
      console.error("[plaid-consumer] message failed:", err instanceof Error ? err.message : err);
      message.retry();
    }
  }
}

async function processPlaidWebhook(msg: PlaidQueueMessage, env: ConsumerEnv): Promise<void> {
  // Only TRANSACTIONS webhooks trigger a sync today.
  if (msg.webhookType !== "TRANSACTIONS") return;
  const interesting = ["SYNC_UPDATES_AVAILABLE", "INITIAL_UPDATE", "HISTORICAL_UPDATE", "DEFAULT_UPDATE"];
  if (!interesting.includes(msg.webhookCode)) return;

  // Look up the owning user from compound-core.
  const item = await env.DB_CORE
    .prepare("SELECT user_id FROM plaid_items WHERE item_id = ? LIMIT 1")
    .bind(msg.itemId)
    .first<{ user_id: string }>();
  if (!item) {
    await writeAudit(env, null, "plaid_item_not_found", { itemId: msg.itemId });
    return;
  }

  // Plaid sync logic lives in lib/plaid/sync — we can't import it here
  // because it relies on getCloudflareContext which only resolves inside
  // the main worker. The consumer instead enqueues a self-fetch against
  // the main worker to do the work, OR we replicate the lib here.
  //
  // For now: write a queue-driven shadow audit row so the main worker's
  // existing cron-style sync can pick it up via the D1 bridge table. This
  // keeps Phase 5 a non-breaking strangler-pattern.
  await env.DB_CORE
    .prepare(
      `INSERT INTO transactions_sync_queue
         (id, plaid_item_id, user_id, trigger, webhook_event_id)
       VALUES (?, ?, ?, 'webhook', ?)`,
    )
    .bind(crypto.randomUUID(), msg.itemId, item.user_id, msg.webhookEventId ?? null)
    .run();

  await writeAudit(env, item.user_id, "plaid_queue_processed", {
    webhookType: msg.webhookType,
    webhookCode: msg.webhookCode,
    itemId: msg.itemId,
  });
}

// ── Stripe queue consumer ────────────────────────────────────────────────────

async function handleStripeBatch(
  batch: MessageBatch<StripeQueueMessage>,
  env: ConsumerEnv,
): Promise<void> {
  for (const message of batch.messages) {
    try {
      await processStripeEvent(message.body, env);
      message.ack();
    } catch (err) {
      console.error("[stripe-consumer] message failed:", err instanceof Error ? err.message : err);
      message.retry();
    }
  }
}

async function processStripeEvent(msg: StripeQueueMessage, env: ConsumerEnv): Promise<void> {
  // Same strangler pattern: the heavy lift (subscription upserts, customer
  // resolution) lives in the main worker's /api/webhooks/stripe route. We
  // just dedupe-record here so the main route can short-circuit duplicates.
  await writeAudit(env, null, "stripe_queue_received", {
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
      console.error("[email-consumer] message failed:", err instanceof Error ? err.message : err);
      message.retry();
    }
  }
}

async function sendQueuedEmail(msg: EmailQueueMessage, env: ConsumerEnv): Promise<void> {
  // Template registry — these strings match the Resend template IDs we
  // create in the Resend dashboard. Phase 6 adds AI-personalised content
  // for the `reengage` case.
  const templates: Record<EmailQueueMessage["type"], string> = {
    reauth_required: "reauth_required",
    bank_disconnect_warning: "bank_disconnect_warning",
    bank_disconnected_inactive: "bank_disconnected_inactive",
    reengage: "reengage",
  };
  const template = templates[msg.type];
  if (!template) return;

  const subjectFor = (m: EmailQueueMessage): string => {
    switch (m.type) {
      case "reauth_required":          return `Action required: reconnect ${m.institution}`;
      case "bank_disconnect_warning":  return `We'll disconnect your bank in ${m.daysUntilDisconnect} days`;
      case "bank_disconnected_inactive": return "Your bank connection has been removed";
      case "reengage":                  return "Your budget update is waiting";
    }
  };

  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${env.RESEND_API_KEY}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      from: "Compound <hello@makeitcompound.com>",
      to: [msg.email],
      subject: subjectFor(msg),
      template_id: template,
      dynamic_template_data: { ...msg, ctaUrl: "https://makeitcompound.com/app" },
    }),
  });
  if (!res.ok) throw new Error(`Resend failed ${res.status}: ${await res.text()}`);
}

// ── Helpers ──────────────────────────────────────────────────────────────────

async function writeAudit(
  env: ConsumerEnv,
  userId: string | null,
  action: string,
  metadata: Record<string, unknown>,
): Promise<void> {
  try {
    await env.DB_AUDIT
      .prepare(
        `INSERT INTO audit_log (id, user_id, action, metadata, success)
         VALUES (?, ?, ?, ?, 1)`,
      )
      .bind(crypto.randomUUID(), userId, action, JSON.stringify(metadata))
      .run();
  } catch {
    /* never block on audit */
  }
}
