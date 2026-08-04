/**
 * Method-system error states (Gap 7) — one component per failure family.
 * Shared rules: plain-English headline (never the word "error"), a specific
 * reason when safe to share, a clear next action, and NEVER a stack trace or
 * internal code slug. Sentry decisions live with the CALLERS (some of these
 * states are expected behavior, not errors); these stay presentational.
 */
export { default as MethodNotSetError } from "./MethodNotSetError";
export { default as AIUnavailableCard } from "./AIUnavailableCard";
export { default as SetupIncompleteSection } from "./SetupIncompleteSection";
export { default as HouseholdInviteError } from "./HouseholdInviteError";
export { default as CoachManagedMethod } from "./CoachManagedMethod";
export { default as TemplateUnavailable } from "./TemplateUnavailable";
export { default as SetupExpired } from "./SetupExpired";
export { default as StaleDeploymentFallback } from "./StaleDeploymentFallback";
