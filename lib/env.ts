/**
 * Server-side environment validation.
 *
 * Backed by the Zod schema in `@/schemas/env`. Two entry points:
 *   • validateEnv() — returns structured { ok, missing, warnings } for /api/health
 *   • assertEnv()   — throws with a readable summary on startup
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

import { safeParseEnv, type EnvParseError } from "@/schemas/env";

export type EnvValidationResult = {
  ok: boolean;
  /** Variables that failed Zod validation (missing or malformed). */
  missing: string[];
  warnings: string[];
  /** Detailed per-variable issues — preserved for /api/health diagnostics. */
  errors: EnvParseError[];
};

export function validateEnv(): EnvValidationResult {
  const result = safeParseEnv(process.env);
  return {
    ok:       result.ok,
    missing:  result.errors.map((e) => e.variable),
    warnings: result.warnings,
    errors:   result.errors,
  };
}

/** Throws if any required server env var is missing or malformed. */
export function assertEnv(): void {
  const { ok, errors } = validateEnv();
  if (ok) return;

  const summary = errors.map((e) => `  • ${e.variable}: ${e.message}`).join("\n");
  throw new Error(
    `Environment validation failed:\n${summary}\n\n` +
    "Check your .env.local or Cloudflare Pages environment settings."
  );
}
