/**
 * Server-side environment validation.
 * Import this in any server entrypoint to catch missing vars early.
 * Never import from client components — it exposes secret names.
 *
 * Resilience tuning (all optional — defaults shown):
 *   PLAID_RETRY_MAX                 3        Max retry attempts per Plaid call
 *   PLAID_RETRY_BASE_DELAY_MS       500      Base back-off delay in ms
 *   PLAID_RETRY_MAX_DELAY_MS        30000    Cap on back-off delay in ms
 *   PLAID_REQUEST_TIMEOUT_MS        10000    Per-call timeout in ms
 *   PLAID_CIRCUIT_BREAKER_THRESHOLD 5        Consecutive failures before opening
 *   PLAID_CIRCUIT_BREAKER_RESET_MS  60000    Open duration before half-open probe
 *   SUPABASE_RETRY_MAX              2        Max retry attempts per Supabase call
 *   SUPABASE_RETRY_BASE_DELAY_MS    300      Base back-off delay in ms
 *   SUPABASE_REQUEST_TIMEOUT_MS     8000     Per-call timeout in ms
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

  // Warn on non-numeric resilience overrides so misconfigured vars surface clearly.
  const numericResilienceVars = [
    "PLAID_RETRY_MAX",
    "PLAID_RETRY_BASE_DELAY_MS",
    "PLAID_RETRY_MAX_DELAY_MS",
    "PLAID_REQUEST_TIMEOUT_MS",
    "PLAID_CIRCUIT_BREAKER_THRESHOLD",
    "PLAID_CIRCUIT_BREAKER_RESET_MS",
    "SUPABASE_RETRY_MAX",
    "SUPABASE_RETRY_BASE_DELAY_MS",
    "SUPABASE_REQUEST_TIMEOUT_MS",
  ] as const;

  for (const key of numericResilienceVars) {
    const raw = process.env[key];
    if (raw !== undefined && (isNaN(parseInt(raw, 10)) || parseInt(raw, 10) <= 0)) {
      warnings.push(`${key}="${raw}" is not a positive integer — default value will be used`);
    }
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
