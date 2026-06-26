/**
 * Account add/edit form configuration — pure data + the edit-form resolver,
 * kept React-free so it's unit-testable without rendering the client
 * `AccountsManager` (which imports server actions).
 *
 * Each manual-account "kind" has a purpose-built, locked add form. Editing an
 * existing account resolves to that SAME form via `editConfigForAccount`, so a
 * home, credit card, loan, etc. edits with its own fields instead of dumping
 * the user into the generic Account type/Subtype dropdown maze (2026-06-25
 * report: editing any manual account — a home especially — showed "edit options
 * for a regular account").
 */

/** Per-kind configuration for the locked forms (the "Add account ▾" menu and
 *  the matching edit forms). When omitted on `AccountForm` the form is the full
 *  generic editor with type/subtype pickers. */
export interface AccountFormConfig {
  /** Locked account type — rendered as a hidden field, no type picker. */
  type: string;
  /** Single locked subtype (hidden), OR a short choice list rendered as a
   *  compact dropdown (e.g. Checking/Savings, Mortgage/Student/…). */
  subtype?: string;
  subtypeChoices?: { value: string; label: string }[];
  /** Label + hint for the amount field (e.g. "Balance owed", "Current value"). */
  balanceLabel: string;
  balanceHint?: string;
  /** Show institution + last-4 + available-balance (bank-like accounts only). */
  showBankFields?: boolean;
  /** Show an editable "Property address" field (home/property only). The
   *  address is a plain account attribute, editable here independent of the AVM
   *  auto-valuation link or Plus tier. */
  showAddressFields?: boolean;
}

/** The "Add account ▾" menu kinds. */
export type AddKind = "cash" | "credit" | "loan" | "investment" | "home" | "vehicle" | "other";

export function capitalize(s: string): string {
  return s.replace(/\b\w/g, (c) => c.toUpperCase());
}

/** Structured parts of a property address, the inverse of
 *  `formatHomeValueAddress` (lib/home-value/provider). */
export interface ParsedAddress {
  line1: string;
  city: string;
  state: string;
  postalCode: string;
}

/**
 * Best-effort split of a stored single-line US address back into its parts so
 * the property edit form can seed City/State/ZIP separately instead of dumping
 * the whole string into the street box (2026-06-26 report: "the property
 * address is all in one box"). Handles both shapes we store: our own split
 * inputs join as `line1, city, state, postalCode` (4 comma parts), while a
 * manually-typed single line is usually `123 Main St, Austin, TX 78701` (state
 * + ZIP fused). Parsing is purely cosmetic — the parts are re-joined by
 * `formatHomeValueAddress` on save, so a mis-split only reshuffles the same
 * stored string. Anything it can't confidently place stays in `line1`.
 */
export function parseStoredAddress(stored: string | null | undefined): ParsedAddress {
  const rest = (stored ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  let city = "", state = "", postalCode = "";

  // 1. Trailing ZIP (5 or 5-4) — may be fused with the state in the last part.
  if (rest.length) {
    const m = rest[rest.length - 1]!.match(/^(.*?)\s*(\d{5}(?:-\d{4})?)$/);
    if (m) {
      postalCode = m[2]!;
      if (m[1]!.trim()) rest[rest.length - 1] = m[1]!.trim();
      else rest.pop();
    }
  }
  // 2. Trailing 2-letter state abbreviation.
  if (rest.length) {
    const m = rest[rest.length - 1]!.match(/^([A-Za-z]{2})$/);
    if (m) { state = m[1]!.toUpperCase(); rest.pop(); }
  }
  // 3. City is the next part from the end, but only when a street line remains.
  if (rest.length > 1) city = rest.pop()!;

  return { line1: rest.join(", "), city, state, postalCode };
}

export const ADD_FORM_CONFIG: Record<Exclude<AddKind, "home" | "investment">, AccountFormConfig> = {
  cash: {
    type: "depository",
    subtypeChoices: [{ value: "checking", label: "Checking" }, { value: "savings", label: "Savings" }],
    balanceLabel: "Current balance",
    showBankFields: true,
  },
  credit: {
    type: "credit",
    subtype: "credit card",
    balanceLabel: "Balance owed",
    balanceHint: "What you currently owe on the card.",
    showBankFields: true,
  },
  loan: {
    type: "loan",
    subtypeChoices: [
      { value: "mortgage", label: "Mortgage" },
      { value: "student",  label: "Student loan" },
      { value: "auto",     label: "Auto loan" },
      { value: "other",    label: "Other loan" },
    ],
    balanceLabel: "Balance owed",
    balanceHint: "The remaining amount you owe.",
  },
  vehicle: { type: "other", subtype: "vehicle", balanceLabel: "Current value" },
  other:   { type: "other", subtype: "other",   balanceLabel: "Current value" },
};

// Editing a home/property uses a locked, home-appropriate form (Name + Current
// value + street address). The address is a plain, editable attribute here —
// any home keeps an address whether or not it's AVM auto-valued (2026-06-25
// report: a manually-valued home had no way to edit its address). The AVM
// HomeValuePanel below the row reuses the same stored address.
export const PROPERTY_EDIT_CONFIG: AccountFormConfig = {
  type: "other",
  subtype: "property",
  balanceLabel: "Current value",
  showBankFields: false,
  showAddressFields: true,
};

// Investment quick-add/edit form config (type=investment, balance only).
export const INVESTMENT_CONFIG: AccountFormConfig = {
  type: "investment",
  subtype: "other",
  balanceLabel: "Current balance",
  showBankFields: false,
};

/**
 * Resolve the EDIT form for an existing account to the same purpose-built,
 * locked form its "kind" uses on the add menu — so editing lines up with how
 * the account was added, instead of the generic type/subtype dropdown maze.
 */
export function editConfigForAccount(a: { type: string; subtype: string }): AccountFormConfig {
  if (a.type === "investment") return INVESTMENT_CONFIG;
  if (a.type === "other" && a.subtype === "property") return PROPERTY_EDIT_CONFIG;

  let base: AccountFormConfig;
  switch (a.type) {
    case "depository": base = ADD_FORM_CONFIG.cash;   break;
    case "credit":     base = ADD_FORM_CONFIG.credit; break;
    case "loan":       base = ADD_FORM_CONFIG.loan;   break;
    default:           base = a.subtype === "vehicle" ? ADD_FORM_CONFIG.vehicle : ADD_FORM_CONFIG.other;
  }
  // Preserve a subtype that isn't in the kind's standard choice list (e.g. a
  // depository "money market") by prepending it — otherwise the locked Select
  // would silently retype the account to its first option on save.
  if (base.subtypeChoices && a.subtype && !base.subtypeChoices.some((c) => c.value === a.subtype)) {
    base = { ...base, subtypeChoices: [{ value: a.subtype, label: capitalize(a.subtype) }, ...base.subtypeChoices] };
  }
  return base;
}
