// Type-only declaration of the Cloudflare Worker environment bindings.
// Mirrors wrangler.jsonc — keep them in sync.

// Required so the `cloudflare:workers` virtual module (Workflow base class +
// runtime helpers) is in scope for src/workers/workflows/*.ts. The import-
// style alternative isn't equivalent — Workflow types live behind a triple-
// slash module declaration in @cloudflare/workers-types.
// eslint-disable-next-line @typescript-eslint/triple-slash-reference
/// <reference types="@cloudflare/workers-types" />

import type {
  D1Database,
  KVNamespace,
  Queue,
  R2Bucket,
  VectorizeIndex,
  Ai,
  Fetcher,
  AnalyticsEngineDataset,
  ImagesBinding,
  Workflow,
} from "@cloudflare/workers-types";
import type { CloudflareEmailSender } from "@/lib/email/cloudflare-send";

export interface CompoundEnv {
  // D1
  DB_CORE: D1Database;
  DB_LEDGER: D1Database;
  DB_AUDIT: D1Database;
  DB_SESSIONS: D1Database;
  /** Global shared cache — merchant_intelligence (Plaid Enrich results
   *  keyed by raw-description hash, shared across all users). See
   *  src/db/schema/cache.sql + docs/db-split-plan.md. */
  DB_CACHE: D1Database;
  /** Per-user in-app notifications. Staged migration target from
   *  compound-core.notifications — see docs/db-split-plan.md. */
  DB_NOTIFS: D1Database;

  // KV
  KV_CACHE: KVNamespace;

  // Queues (producers — consumers are wired via separate workers)
  PLAID_QUEUE: Queue<unknown>;
  // Billing-webhook mirror queue. Binding renamed from STRIPE_QUEUE; the
  // underlying CF queue resource is `compound-billing-queue` (see
  // wrangler[.consumer].jsonc), which the consumer's switch matches on by name.
  // NOTE: this is a NEW queue resource — it must be created before cutover, and
  // any messages still sitting in the old `compound-stripe-queue` are abandoned.
  BILLING_QUEUE: Queue<unknown>;
  EMAIL_QUEUE: Queue<unknown>;
  // Optional — wake signal for transactions_sync_queue work. May be absent
  // in test env / older deploys, in which case enqueueSync() falls back to
  // relying on the */30 backstop cron alone.
  SYNC_TRIGGER_QUEUE?: Queue<unknown>;

  // R2
  /** PUBLIC bucket (compound-files) — served bucket-wide at
   *  assets.makeitcompound.com. Only avatars/, coach-avatars/ and
   *  brand-logos/ may be written here. */
  R2: R2Bucket;
  /** PRIVATE bucket (compound-private) — monthly reports, GDPR exports and
   *  cold archives. No public domain. Optional only so reads can fall back
   *  gracefully; writes go through requirePrivateR2() which throws when
   *  unbound (lib/r2-private.ts). */
  R2_PRIVATE?: R2Bucket;
  NEXT_INC_CACHE_R2_BUCKET: R2Bucket;

  // Vectorize + Workers AI
  VECTORIZE: VectorizeIndex;
  /** PUBLIC-CONTENT index (compound-content) — blog/resources/courses only,
   *  split from compound-embeddings 2026-07-14 so the unauthenticated
   *  /api/search path queries an index that physically holds no user data.
   *  Main worker only (the consumer never touches content). Optional so the
   *  consumer's env typechecks; content functions go through
   *  requireContentIndex() which throws when unbound. */
  VECTORIZE_CONTENT?: VectorizeIndex;
  AI: Ai;

  /** Cloudflare Email Sending binding (`send_email` in wrangler.jsonc).
   *  Admin-only alerts route here (trackedSend via:"cloudflare") with a
   *  Resend fallback. Optional so a deploy without the binding degrades to
   *  Resend-only. */
  EMAIL_SEND?: CloudflareEmailSender;

  // Cloudflare Images binding — used for avatar resize/WebP conversion.
  // Configured in wrangler.jsonc under `images.binding`.
  IMAGES: ImagesBinding;

  // Cloudflare Analytics Engine — product event sink (lib/analytics/track.ts)
  ANALYTICS: AnalyticsEngineDataset;

  // Cloudflare Workflows. Account-deletion workflow class is hosted on the
  // consumer worker; this is a cross-worker binding (script_name in wrangler).
  // Triggered from /api/jobs/hard-delete.
  WORKFLOW_ACCOUNT_DELETION: Workflow;
  /** Cross-worker binding to the consumer-hosted PlaidOnboardingWorkflow.
   *  Optional — when absent (or the flag is off), initial sync uses PLAID_QUEUE.
   *  Created from /api/plaid/exchange via lib/plaid/trigger-initial-sync. */
  WORKFLOW_PLAID_ONBOARDING?: Workflow;

  // Plain vars (from wrangler.jsonc [vars])
  AI_GATEWAY_URL: string;
  CLOUDFLARE_ACCOUNT_ID: string;
  DB_CORE_ID: string;
  DB_LEDGER_ID: string;
  DB_AUDIT_ID: string;
  DB_SESSIONS_ID: string;
  NEXT_PUBLIC_SUPABASE_URL: string;
  NEXT_PUBLIC_SUPABASE_ANON_KEY: string;
  /** Admin alerts (cost thresholds, webhook silence, dead-lettered events). */
  ADMIN_ALERT_EMAIL?: string;
  /** Consumer worker base URL — main worker pushes to its NotificationHub DO. */
  CONSUMER_WORKER_URL?: string;
  /** VAPID public key (base64url) for Web Push — handed to the browser via
   *  /api/push/vapid. Public by design. The private key + subject live as
   *  secrets on the CONSUMER worker, where the push fan-out runs. */
  VAPID_PUBLIC_KEY?: string;
  /** Shared secret for cross-worker callbacks (cron, notification push, account-deletion step). */
  JOBS_TRIGGER_SECRET?: string;
  /** From-address override for transactional emails. Defaults to noreply@makeitcompound.com. */
  RESEND_FROM_EMAIL?: string;
  NEXT_PUBLIC_SITE_URL?: string;

  ASSETS: Fetcher;

  /** Service binding to the consumer worker — used by lib/realtime.ts and
   *  lib/log.ts (Sentry forward) for in-isolate RPC without DNS. */
  CONSUMER?: Fetcher;

  // Secrets (set via `wrangler secret put`)
  SUPABASE_JWT_SECRET: string;
  SUPABASE_SERVICE_ROLE_KEY: string;
  DATA_ENCRYPTION_KEY: string;
  HEALTH_CHECK_SECRET: string;
  CLOUDFLARE_API_TOKEN: string;
  /** Optional. Cloudflare API token scoped to Account Analytics: Read ONLY —
   *  deliberately separate from CLOUDFLARE_API_TOKEN (Browser Rendering:
   *  Edit) so the least-privileged credential reads search-analytics data.
   *  Read directly via process.env in lib/admin/search-analytics.ts (main
   *  worker only). Unset = /admin/search-analytics shows a "not configured"
   *  state, never an error. */
  ANALYTICS_SQL_TOKEN?: string;
  RESEND_API_KEY: string;
  RESEND_WEBHOOK_SECRET?: string;
  RESEND_WEBHOOK_SECRET_PREVIOUS?: string;
  ADMIN_EMAIL: string;
  PLAID_CLIENT_ID: string;
  PLAID_SECRET: string;
  PLAID_WEBHOOK_SECRET: string;
  /** "production" | "development" | "sandbox". Routes Plaid API base URLs.
   *  Sandbox is free; production bills per Plaid's pricing. */
  PLAID_ENV?: string;
  /** Set to "true" to enable Plaid Investments holdings sync. Gates the
   *  HOLDINGS:DEFAULT_UPDATE webhook → /investments/holdings/get flow in
   *  lib/plaid/investments.ts. ~$0.18 per connected investment account/mo
   *  when enabled. Disable in dev to avoid sandbox billing surprises. */
  PLAID_INVESTMENTS_ENABLED?: string;
  /** Set to "true" to enable Plaid Recurring Transactions stream sync. Gates
   *  the RECURRING_TRANSACTIONS webhook → /transactions/recurring/get flow in
   *  lib/plaid/recurring.ts. ~$0.15 per connected account/mo when enabled (on
   *  top of the transactions base). When off, the recurring product is never
   *  initialized, so Plaid stops firing the webhook and stops billing for it;
   *  bill detection falls back to the heuristic (lib/recurring.ts). */
  PLAID_RECURRING_ENABLED?: string;
  /** Financial Modeling Prep API key. When unset, fund_metrics rows stay
   *  in 'disabled' status and the drain cron is a no-op. */
  FMP_API_KEY?: string;
  // Paddle billing (sole payment provider; Stripe removed 2026-06-16).
  PADDLE_API_KEY?: string;
  PADDLE_ENV?: string;            // "sandbox" (default) | "production"
  PADDLE_WEBHOOK_SECRET?: string;
  PADDLE_CLIENT_TOKEN?: string;   // public client-side token for the /checkout page
  PADDLE_MONTHLY_PRICE_ID?: string;
  PADDLE_ANNUAL_PRICE_ID?: string;
  /** Compound Plus (upper tier) price ids. Optional — Plus can ship post-launch.
   *  Drive classifyPaddlePrice → tier='plus'. */
  PADDLE_PLUS_MONTHLY_PRICE_ID?: string;
  PADDLE_PLUS_ANNUAL_PRICE_ID?: string;
  PADDLE_COACH_STARTER_PRICE_ID?: string;
  PADDLE_COACH_GROWTH_PRICE_ID?: string;
  PADDLE_COACH_PRO_PRICE_ID?: string;
  PADDLE_COACH_SEAT_PRICE_ID?: string;
  /** Cloudflare Turnstile secret key. Verifies tokens issued by the
   *  NEXT_PUBLIC_TURNSTILE_SITE_KEY widget. When unset, server-side
   *  verification is skipped (dev / preview). Supabase-routed forms
   *  (sign-in, signup) verify via Supabase's built-in support and do
   *  not read this secret. */
  TURNSTILE_SECRET_KEY?: string;
}
