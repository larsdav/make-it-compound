/**
 * Server-side environment validation.
 * Import this in any server entrypoint to catch missing vars early.
 * Never import from client components — it exposes secret names.
 */

const REQUIRED_SERVER_VARS = [
  "NEXT_PUBLIC_SUPABASE_URL",
  "NEXT_PUBLIC_SUPABASE_ANON_KEY",
  "SUPABASE_SERVICE_ROLE_KEY",
  "DATA_ENCRYPTION_KEY",
  "RESEND_API_KEY",
] as const;

const REQUIRED_FOR_PLAID = [
  "PLAID_CLIENT_ID",
  "PLAID_SECRET",
] as const;

export type EnvValidationResult = {
  ok: boolean;
  missing: string[];
  warnings: string[];
};

export function validateEnv(): EnvValidationResult {
  const missing: string[] = [];
  const warnings: string[] = [];

  for (const key of REQUIRED_SERVER_VARS) {
    if (!process.env[key]) missing.push(key);
  }

  for (const key of REQUIRED_FOR_PLAID) {
    if (!process.env[key]) warnings.push(`${key} (Plaid features disabled)`);
  }

  if (!process.env.RESEND_FROM_EMAIL) {
    warnings.push("RESEND_FROM_EMAIL not set — emails will use noreply@makeitcompound.com");
  }

  if (process.env.PLAID_ENV && !["sandbox", "development", "production"].includes(process.env.PLAID_ENV)) {
    warnings.push(`PLAID_ENV="${process.env.PLAID_ENV}" is not a valid value (sandbox|development|production)`);
  }

  return { ok: missing.length === 0, missing, warnings };
}

/**
 * Throws if any required server env var is missing.
 * Call during app startup or in the health check route.
 */
export function assertEnv(): void {
  const { ok, missing } = validateEnv();
  if (!ok) {
    throw new Error(
      `Missing required environment variables: ${missing.join(", ")}. ` +
      "Check your .env.local or Cloudflare Pages environment settings."
    );
  }
}
