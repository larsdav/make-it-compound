/**
 * Shared metadata for the four indexable method landing pages — used by the
 * hub's card grid + ItemList JSON-LD, and by each method page's cross-link
 * row. Display names mirror BUDGET_METHOD_INFO (lib/budget-methods/types.ts)
 * so marketing copy never drifts from the product's own naming.
 */
export interface MethodPageInfo {
  slug: string;
  /** Client-facing method name (matches BUDGET_METHOD_INFO). */
  name: string;
  /** Hub card headline / cross-link label. */
  cardTitle: string;
  cardBlurb: string;
  eyebrow: string;
}

export const METHOD_PAGES: MethodPageInfo[] = [
  {
    slug: "pay-yourself-first",
    name: "Pay Yourself First",
    cardTitle: "Pay Yourself First",
    cardBlurb: "Set one savings target, see what's left to spend. No categories at all.",
    eyebrow: "Simplest",
  },
  {
    slug: "50-30-20",
    name: "50/30/20",
    cardTitle: "50/30/20 Budget",
    cardBlurb: "Needs, wants, and savings at a fixed ratio that always sums to 100%.",
    eyebrow: "A Simple Rule",
  },
  {
    slug: "envelope",
    name: "Envelope",
    cardTitle: "Envelope Budgeting",
    cardBlurb: "Fund named envelopes each month and spend them down — balances carry forward.",
    eyebrow: "Strict Carry-Forward",
  },
  {
    slug: "zero-based",
    name: "Zero-Based",
    cardTitle: "Zero-Based Budgeting",
    cardBlurb: "Give every dollar of income a job until nothing is left unassigned.",
    eyebrow: "Full Control",
  },
];
