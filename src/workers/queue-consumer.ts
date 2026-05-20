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
  DurableObjectNamespace,
} from "@cloudflare/workers-types";
import { runDailyCron } from "./cron/daily";
import { runStaleItemDetector } from "./cron/stale-items";
import { runWeeklyScoreCron } from "./cron/weekly-score";
import { runNudgeCron } from "./cron/nudge";
import { runWinsCron } from "./cron/wins";
import { runMonthlyReportCron } from "./cron/monthly-report";
import { runTrialEmailSequence } from "./cron/trial-emails";
import { jwtVerify } from "jose";

export { NotificationHub } from "./notification-hub";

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
  NOTIFICATION_HUB: DurableObjectNamespace;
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
  SUPABASE_JWT_SECRET: string;
  JOBS_TRIGGER_SECRET: string;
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
  // Legacy shape (no `kind` discriminant) — older /api/plaid/webhook
  // payloads still in flight at cutover. Treated as kind="webhook".
  | {
      webhookType: string;
      webhookCode: string;
      itemId: string;
      webhookEventId?: string;
      receivedAt: string;
    };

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
  async fetch(request: Request, env: ConsumerEnv): Promise<Response> {
    const url = new URL(request.url);

    if (request.method === "GET" && url.pathname === "/ws/notify") {
      return handleWsUpgrade(request, env, url);
    }
    if (request.method === "POST" && url.pathname === "/__notify-internal") {
      return handleInternalPush(request, env);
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
      case "0 6 * * 1":
        ctx.waitUntil(runWeeklyScoreCron(env));
        return;
      case "0 10 * * 3":
        ctx.waitUntil(runNudgeCron(env));
        return;
      case "0 15 * * 5":
        ctx.waitUntil(runWinsCron(env));
        return;
      case "0 7 1 * *":
        ctx.waitUntil(runMonthlyReportCron(env));
        return;
      case "0 9 * * *":
        ctx.waitUntil(runTrialEmailSequence(env));
        return;
      default:
        console.warn(`[consumer/scheduled] unknown cron pattern: ${controller.cron}`);
    }
  },
};

export default consumerWorker;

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
  // Discriminate. New shape: explicit `kind`. Legacy: assume webhook.
  const kind = "kind" in msg ? msg.kind : "webhook";

  // ── initial_link: synthetic message from /api/plaid/exchange ─────────────
  if (kind === "initial_link") {
    const itemId = msg.itemId;
    const item = await env.DB_CORE
      .prepare("SELECT user_id FROM plaid_items WHERE item_id = ? LIMIT 1")
      .bind(itemId)
      .first<{ user_id: string }>();
    if (!item) {
      await writeAudit(env, null, "plaid_item_not_found", { itemId, kind });
      return;
    }
    await runSyncForItem(itemId, item.user_id, env, kind);
    return;
  }

  // ── webhook path ────────────────────────────────────────────────────────
  // Only TRANSACTIONS-product webhooks trigger a sync today.
  const w = msg as Exclude<PlaidQueueMessage, { kind: "initial_link" }>;
  if (w.webhookType !== "TRANSACTIONS") return;
  const interesting = ["SYNC_UPDATES_AVAILABLE", "INITIAL_UPDATE", "HISTORICAL_UPDATE", "DEFAULT_UPDATE"];
  if (!interesting.includes(w.webhookCode)) return;

  const item = await env.DB_CORE
    .prepare("SELECT user_id FROM plaid_items WHERE item_id = ? LIMIT 1")
    .bind(w.itemId)
    .first<{ user_id: string }>();
  if (!item) {
    await writeAudit(env, null, "plaid_item_not_found", { itemId: w.itemId });
    return;
  }
  await runSyncForItem(w.itemId, item.user_id, env, w.webhookCode);
}

/**
 * Pull lib/plaid/sync into the consumer worker by passing env directly.
 * The same library serves the main worker (via getCloudflareContext
 * fallback) and the consumer worker (via explicit env injection) — single
 * source of truth, no D1 bridge required.
 */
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
    await writeAudit(env, userId, "plaid_sync_failed", {
      itemId: plaidItemId,
      trigger: triggerLabel,
      error: err instanceof Error ? err.message : String(err),
    });
    throw err;
  }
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

// ── Notification HTTP handlers ──────────────────────────────────────────────

/**
 * Verify a short-lived JWT and upgrade the request to a WebSocket against
 * the user's NotificationHub DO. The DO holds the socket using the
 * hibernation API so idle connections cost ~$0.
 */
async function handleWsUpgrade(
  request: Request,
  env: ConsumerEnv,
  url: URL,
): Promise<Response> {
  const token = url.searchParams.get("token");
  if (!token) return new Response("missing token", { status: 401 });

  let userId: string;
  try {
    const key = new TextEncoder().encode(env.SUPABASE_JWT_SECRET);
    const { payload } = await jwtVerify(token, key, { algorithms: ["HS256"] });
    if (typeof payload.sub !== "string") throw new Error("no sub");
    userId = payload.sub;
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
  const res = await stub.fetch(forwarded as unknown as Parameters<typeof stub.fetch>[0]);
  return res as unknown as Response;
}

/**
 * Internal push endpoint — called by lib/notifications.notify() on the
 * main app worker. Auth is a shared secret; payload routes into the right
 * NotificationHub DO. Idempotent: a duplicate push just broadcasts twice
 * which the client de-dupes on `id`.
 */
async function handleInternalPush(request: Request, env: ConsumerEnv): Promise<Response> {
  const secret = request.headers.get("x-jobs-secret");
  if (!secret || secret !== env.JOBS_TRIGGER_SECRET) {
    return new Response(null, { status: 404 });
  }
  const body = await request.json().catch(() => null) as {
    userId?: string;
    notification?: unknown;
    invalidate?: { tables: string[] };
  } | null;
  if (!body?.userId || (!body.notification && !body.invalidate)) {
    return new Response("bad body", { status: 400 });
  }

  const id = env.NOTIFICATION_HUB.idFromName(body.userId);
  const stub = env.NOTIFICATION_HUB.get(id);

  // Two push shapes:
  //   • notification → DO /push     → broadcast `{type:"notification", payload}`
  //   • invalidate   → DO /invalidate → broadcast `{type:"invalidate", payload}`
  const path = body.notification ? "/push" : "/invalidate";
  const payload = body.notification
    ? { notification: body.notification }
    : { invalidate: body.invalidate };
  const res = await stub.fetch(`https://do${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  });
  return res as unknown as Response;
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
