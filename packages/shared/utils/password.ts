/**
 * Account password policy — canonical source of truth (2026-06-12).
 *
 * Mirrored at `lib/auth/password-policy.ts` for the web app (web and
 * packages/shared can't import each other — same arrangement as brand.ts).
 * A jest guard (`packages/shared/__tests__/password-policy-sync.test.ts`)
 * fails if the two ever diverge. Edit HERE first, then mirror.
 *
 * Policy: more than 10 characters, with at least one lowercase letter, one
 * uppercase letter, one digit, and one symbol. Enforced server-side in
 * `setPasswordAction` / `signupWithPassword`; the UI checklists
 * (web `components/auth/PasswordRequirements.tsx`, mobile
 * `mobile/components/PasswordRequirements.tsx`) render these same rules.
 * Sign-IN never applies the policy — passwords set before a policy change
 * must keep working.
 */

/** Length must be GREATER THAN 10 — i.e. at least 11 characters. */
export const PASSWORD_MIN_LENGTH = 11;
export const PASSWORD_MAX_LENGTH = 256;

export type PasswordRuleKey = "length" | "lowercase" | "uppercase" | "digit" | "symbol";

/** Ordered for display in the requirements checklists. */
export const PASSWORD_RULES: ReadonlyArray<{ key: PasswordRuleKey; label: string }> = [
  { key: "length",    label: "More than 10 characters" },
  { key: "lowercase", label: "A lowercase letter" },
  { key: "uppercase", label: "An uppercase letter" },
  { key: "digit",     label: "A number" },
  { key: "symbol",    label: "A symbol (e.g. ! @ # $)" },
];

/** Per-rule pass/fail — drives the live checklist UI. ASCII classes only
 *  (Hermes-safe); non-ASCII letters count toward the symbol rule. */
export function checkPasswordRules(password: string): Record<PasswordRuleKey, boolean> {
  return {
    length:    password.length >= PASSWORD_MIN_LENGTH,
    lowercase: /[a-z]/.test(password),
    uppercase: /[A-Z]/.test(password),
    digit:     /[0-9]/.test(password),
    symbol:    /[^A-Za-z0-9]/.test(password),
  };
}

/** True when every rule passes and the password fits in storage. */
export function passwordMeetsPolicy(password: string): boolean {
  return (
    password.length <= PASSWORD_MAX_LENGTH &&
    Object.values(checkPasswordRules(password)).every(Boolean)
  );
}
