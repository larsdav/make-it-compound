import { NextResponse } from "next/server";
import { validateEnv } from "@/lib/env";
import { getPlaidCircuitBreakerSnapshot } from "@/lib/plaid";
import { getPlaidResilienceConfig, getSupabaseResilienceConfig } from "@/lib/resilience";
import { retrySupabaseWithTimeout } from "@/lib/supabase/retry";

/**
 * GET /api/health
 * Returns environment, connectivity, circuit-breaker, and resilience-config status.
 * Useful for diagnosing production deployment issues.
 * Always returns 200 so Cloudflare Pages doesn't mark the deployment unhealthy.
 */
export async function GET() {
  const { ok: envOk, missing, warnings } = validateEnv();

  const checks: Record<string, boolean | string | null> = {
    supabase_url:          !!process.env.NEXT_PUBLIC_SUPABASE_URL,
    supabase_anon_key:     !!process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
    supabase_service_role: !!process.env.SUPABASE_SERVICE_ROLE_KEY,
    encryption_key:        !!process.env.DATA_ENCRYPTION_KEY,
    resend:                !!process.env.RESEND_API_KEY,
    plaid:                 !!(process.env.PLAID_CLIENT_ID && process.env.PLAID_SECRET),
    site_url:              process.env.NEXT_PUBLIC_SITE_URL ?? "(using default)",
    sanity_project:        !!process.env.NEXT_PUBLIC_SANITY_PROJECT_ID,
    supabase_reachable:    null,
  };

  // Supabase connectivity check — with retry + timeout for reliability
  if (process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY) {
    const url    = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const apiKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

    const result = await retrySupabaseWithTimeout(() =>
      fetch(`${url}/rest/v1/`, {
        headers: {
          apikey:        apiKey,
          Authorization: `Bearer ${apiKey}`,
        },
      }).then(async (res) => ({
        data:  res.ok || res.status === 400 ? true : null,
        error: res.ok || res.status === 400 ? null : { message: `HTTP ${res.status}` },
      }))
    );

    checks.supabase_reachable = result.error ? false : true;
  }

  // Plaid circuit-breaker state
  const cbSnapshot   = getPlaidCircuitBreakerSnapshot();
  const plaidConfig  = getPlaidResilienceConfig();
  const supabaseConf = getSupabaseResilienceConfig();

  return NextResponse.json(
    {
      ok:          envOk && checks.supabase_reachable === true,
      env_ok:      envOk,
      missing_vars: missing,
      warnings,
      checks,
      circuit_breakers: {
        plaid: {
          state:                cbSnapshot.state,
          consecutive_failures: cbSnapshot.consecutiveFailures,
          opened_at:            cbSnapshot.openedAt,
          threshold:            cbSnapshot.threshold,
          reset_ms:             cbSnapshot.resetMs,
        },
      },
      resilience_config: {
        plaid: {
          retry_max:                 plaidConfig.maxAttempts,
          retry_base_delay_ms:       plaidConfig.baseDelayMs,
          retry_max_delay_ms:        plaidConfig.maxDelayMs,
          request_timeout_ms:        plaidConfig.timeoutMs,
          circuit_breaker_threshold: plaidConfig.cbThreshold,
          circuit_breaker_reset_ms:  plaidConfig.cbResetMs,
        },
        supabase: {
          retry_max:           supabaseConf.maxAttempts,
          retry_base_delay_ms: supabaseConf.baseDelayMs,
          request_timeout_ms:  supabaseConf.timeoutMs,
        },
      },
      timestamp: new Date().toISOString(),
    },
    { status: 200 }
  );
}
