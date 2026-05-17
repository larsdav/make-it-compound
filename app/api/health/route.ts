import { NextResponse } from "next/server";
import { validateEnv } from "@/lib/env";

/**
 * GET /api/health
 * Returns the status of required environment variables and Supabase connectivity.
 * Useful for diagnosing production deployment issues.
 * Returns 200 even when checks fail so CF Pages doesn't mark the deployment unhealthy.
 */
export async function GET() {
  const { ok: envOk, missing, warnings } = validateEnv();

  const checks: Record<string, boolean | string> = {
    supabase_url: !!process.env.NEXT_PUBLIC_SUPABASE_URL,
    supabase_anon_key: !!process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
    supabase_service_role: !!process.env.SUPABASE_SERVICE_ROLE_KEY,
    encryption_key: !!process.env.DATA_ENCRYPTION_KEY,
    resend: !!process.env.RESEND_API_KEY,
    plaid: !!(process.env.PLAID_CLIENT_ID && process.env.PLAID_SECRET),
    site_url: process.env.NEXT_PUBLIC_SITE_URL ?? "(using default)",
    sanity_project: !!process.env.NEXT_PUBLIC_SANITY_PROJECT_ID,
  };

  // Supabase connectivity check
  if (process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY) {
    try {
      const res = await fetch(
        `${process.env.NEXT_PUBLIC_SUPABASE_URL}/rest/v1/`,
        {
          headers: {
            apikey: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
            Authorization: `Bearer ${process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY}`,
          },
        }
      );
      checks.supabase_reachable = res.ok || res.status === 400;
    } catch {
      checks.supabase_reachable = false;
    }
  } else {
    checks.supabase_reachable = false;
  }

  return NextResponse.json(
    {
      ok: envOk && !!checks.supabase_reachable,
      env_ok: envOk,
      missing_vars: missing,
      warnings,
      checks,
      timestamp: new Date().toISOString(),
    },
    { status: 200 }
  );
}
