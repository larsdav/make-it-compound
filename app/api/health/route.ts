import { NextResponse } from "next/server";

/**
 * GET /api/health
 * Returns the status of required environment variables and Supabase connectivity.
 * Useful for diagnosing production deployment issues.
 * Returns 200 even when checks fail so CF Pages doesn't mark the deployment unhealthy.
 */
export async function GET() {
  const checks: Record<string, boolean | string> = {};

  // Environment variable checks
  checks.supabase_url = !!process.env.NEXT_PUBLIC_SUPABASE_URL;
  checks.supabase_anon_key = !!process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  checks.supabase_service_role = !!process.env.SUPABASE_SERVICE_ROLE_KEY;
  checks.site_url = process.env.NEXT_PUBLIC_SITE_URL ?? "(using default)";
  checks.convertkit_key = !!process.env.CONVERTKIT_API_KEY;
  checks.sanity_project = !!process.env.NEXT_PUBLIC_SANITY_PROJECT_ID;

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
      checks.supabase_reachable = res.ok || res.status === 400; // 400 is fine — means we reached Supabase
    } catch {
      checks.supabase_reachable = false;
    }
  } else {
    checks.supabase_reachable = false;
  }

  const allRequired = checks.supabase_url && checks.supabase_anon_key;

  return NextResponse.json(
    {
      ok: allRequired,
      checks,
      timestamp: new Date().toISOString(),
    },
    { status: 200 }
  );
}
