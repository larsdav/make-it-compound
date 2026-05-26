// Type-only declaration of the Cloudflare Worker environment bindings.
// Mirrors wrangler.jsonc — keep them in sync.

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
} from "@cloudflare/workers-types";

interface FlagNamespace {
  getBooleanValue(
    key: string,
    defaultValue: boolean,
    context?: { targetingKey?: string; [key: string]: unknown },
  ): Promise<boolean>;
}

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
  STRIPE_QUEUE: Queue<unknown>;
  EMAIL_QUEUE: Queue<unknown>;

  // R2
  R2: R2Bucket;
  NEXT_INC_CACHE_R2_BUCKET: R2Bucket;

  // Vectorize + Workers AI
  VECTORIZE: VectorizeIndex;
  AI: Ai;

  // Cloudflare Images binding — used for avatar resize/WebP conversion.
  // Configured in wrangler.jsonc under `images.binding`.
  IMAGES: ImagesBinding;

  // Cloudflare Analytics Engine — product event sink (lib/analytics/track.ts)
  ANALYTICS: AnalyticsEngineDataset;

  // Cloudflare Flagship — feature flags (lib/features.ts)
  FLAGS: FlagNamespace;

  // Plain vars (from wrangler.jsonc [vars])
  AI_GATEWAY_URL: string;
  CLOUDFLARE_ACCOUNT_ID: string;
  DB_CORE_ID: string;
  DB_LEDGER_ID: string;
  DB_AUDIT_ID: string;
  DB_SESSIONS_ID: string;
  NEXT_PUBLIC_SUPABASE_URL: string;
  NEXT_PUBLIC_SUPABASE_ANON_KEY: string;

  // Self-reference + assets (pre-existing)
  WORKER_SELF_REFERENCE: Fetcher;
  ASSETS: Fetcher;

  // Secrets (set via `wrangler secret put`)
  SUPABASE_JWT_SECRET: string;
  SUPABASE_SERVICE_ROLE_KEY: string;
  DATA_ENCRYPTION_KEY: string;
  HEALTH_CHECK_SECRET: string;
  CLOUDFLARE_API_TOKEN: string;
  RESEND_API_KEY: string;
  ADMIN_EMAIL: string;
  PLAID_CLIENT_ID: string;
  PLAID_SECRET: string;
  PLAID_WEBHOOK_SECRET: string;
  /** Set to "true" once Plaid Enrich is licensed + the implementation
   *  is wired live. Gates the cache-miss → enrich-call path so dev/staging
   *  without enrich access still get the cache-read path for free. */
  PLAID_ENRICH_ENABLED?: string;
  /** Set to "true" to enable Plaid Investments holdings sync. Gates the
   *  HOLDINGS:DEFAULT_UPDATE webhook → /investments/holdings/get flow in
   *  lib/plaid/investments.ts. ~$0.18 per connected investment account/mo
   *  when enabled. Disable in dev to avoid sandbox billing surprises. */
  PLAID_INVESTMENTS_ENABLED?: string;
  /** Financial Modeling Prep API key. When unset, fund_metrics rows stay
   *  in 'disabled' status and the drain cron is a no-op. */
  FMP_API_KEY?: string;
  /** Tiingo API key. Optional — when set, the funds module uses Tiingo's
   *  /tiingo/daily/<sym>/prices endpoint for historical data (covers
   *  stocks + ETFs + mutual funds + crypto). Free tier: 50 req/hr,
   *  500 unique symbols/month — enough for our small user base. Used as
   *  the historical-data path when Yahoo /chart fails (Cloudflare Worker
   *  outbound IPs are flagged on query1 and query2 alike). */
  TIINGO_API_KEY?: string;
  STRIPE_SECRET_KEY: string;
  STRIPE_WEBHOOK_SECRET: string;
  STRIPE_MONTHLY_PRICE_ID: string;
  STRIPE_ANNUAL_PRICE_ID: string;
  STRIPE_COACH_STARTER_PRICE_ID: string;
  STRIPE_COACH_GROWTH_PRICE_ID: string;
  STRIPE_COACH_PRO_PRICE_ID: string;
}
