/**
 * Suggested-preset lists shared by the onboarding flows (client components)
 * and the analytics seams (server).
 *
 * Analytics needs these as an allowlist: event payloads may carry a preset
 * name verbatim, but any user-typed name/group is replaced with "custom"
 * before emission so free-text user content never reaches Analytics Engine
 * (lib/analytics/events.ts). Keeping one definition here prevents the UI
 * suggestions and the allowlist from drifting apart.
 */

/** Plan Ahead screen-4 suggested sinking funds. */
export const SUGGESTED_SINKING_FUNDS = [
  "Car repair", "Home repair", "Travel", "Medical", "Clothing",
  "Gifts & holidays", "Back to school",
] as const;

/** Zero-based screen-3 suggested groups + their default categories. */
export const ZERO_BASED_DEFAULT_GROUPS: ReadonlyArray<{
  group: string;
  categories: readonly string[];
}> = [
  { group: "Giving",         categories: ["Tithe", "Charity"] },
  { group: "Saving",         categories: ["Emergency fund", "Retirement", "Other savings goals"] },
  { group: "Housing",        categories: ["Rent/mortgage", "Utilities", "Internet", "Phone"] },
  { group: "Transportation", categories: ["Car payment", "Gas", "Insurance", "Maintenance"] },
  { group: "Food",           categories: ["Groceries", "Dining out"] },
  { group: "Personal",       categories: ["Clothing", "Personal care", "Entertainment", "Subscriptions"] },
  { group: "Lifestyle",      categories: ["Hobbies", "Gifts", "Pets"] },
];

/** Envelope onboarding suggested envelopes (Sprint 7). Color keys map to the
 *  design-system ramps (CUSTOM_COLOR_RAMPS) — never hex values. */
export const ENVELOPE_DEFAULT_ENVELOPES: ReadonlyArray<{
  name: string;
  color: string;
}> = [
  { name: "Groceries",      color: "green" },
  { name: "Dining out",     color: "coral" },
  { name: "Gas",            color: "amber" },
  { name: "Fun money",      color: "purple" },
  { name: "Clothing",       color: "pink" },
  { name: "Personal care",  color: "teal" },
  { name: "Household",      color: "blue" },
  { name: "Gifts",          color: "gray" },
];

/** Analytics-safe sinking-fund name: preset names pass through, anything
 *  user-typed becomes "custom". */
export function analyticsSinkingFundName(name: string): string {
  return (SUGGESTED_SINKING_FUNDS as readonly string[]).includes(name) ? name : "custom";
}

/** Analytics-safe zero-based group name (presets only). */
export function analyticsZeroBasedGroup(group: string): string {
  return ZERO_BASED_DEFAULT_GROUPS.some((g) => g.group === group) ? group : "custom";
}

/** True when the category name is not a suggested default for its group. */
export function isCustomZeroBasedCategory(group: string, name: string): boolean {
  const preset = ZERO_BASED_DEFAULT_GROUPS.find((g) => g.group === group);
  return !preset || !preset.categories.includes(name);
}

/** Analytics-safe envelope name (presets only — user-typed → "custom"). */
export function analyticsEnvelopeName(name: string): string {
  return ENVELOPE_DEFAULT_ENVELOPES.some((e) => e.name === name) ? name : "custom";
}

/** True when the envelope name is not one of the suggested defaults. */
export function isCustomEnvelopeName(name: string): boolean {
  return !ENVELOPE_DEFAULT_ENVELOPES.some((e) => e.name === name);
}
