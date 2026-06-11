/**
 * In-memory step-up proof shared between lib/api.ts (attaches the header)
 * and lib/step-up.ts (mints/clears). Separate module to keep the import
 * graph acyclic — api.ts must not import step-up.ts.
 */

let token: string | null = null;
let expiresAt = 0;

export function getStepUpToken(): string | null {
  if (token && Date.now() < expiresAt) return token;
  return null;
}

export function setStepUpToken(value: string, ttlMs: number): void {
  token = value;
  expiresAt = Date.now() + ttlMs - 10_000;
}

export function clearStepUpToken(): void {
  token = null;
  expiresAt = 0;
}
