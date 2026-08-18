/**
 * User-rule refinement of SYSTEM-detected transfers — lib/plaid/sync.ts
 * (`canRuleOverrideSystemCategory`).
 *
 * Bug (fixed 2026-08-18): `detectSystemCategory` runs before the rule pass and
 * its matches are REMOVED from it (`afterSystem` / `afterSystemRound2`), so a
 * user's own rule was never even evaluated for a row Plaid tagged
 * TRANSFER_IN/TRANSFER_OUT. A "Fidelity → Investment Transfer" rule was
 * therefore silently ignored whenever Plaid supplied the PFC and honoured
 * whenever it didn't — the same merchant landing in a different category
 * depending on invisible Plaid metadata. Observed in production across one
 * household's SoFi/Fidelity transfers, which is what made their earmarked
 * savings sum wrong until the rows were repaired by hand.
 *
 * The fix does NOT simply invert the precedence. The detector wins for a real
 * reason: it guarantees a detected transfer lands on a `kind='transfer'`
 * category and is thus excluded from spending. So the override is gated on the
 * rule's target ALSO being `kind='transfer'` — that is the invariant these
 * tests pin, in both directions.
 *
 * This is the pure, exported extraction of that gate; `upsertTransactions`
 * itself needs a full D1-backed pipeline (accounts, categories, system
 * detection, merchant intelligence, rules) to exercise directly — same split
 * as __tests__/lib/plaid/upsert-ai-skip.test.ts.
 */

import { canRuleOverrideSystemCategory } from "@/lib/plaid/sync";

// Two transfer-kind categories (the generic system one + a user's refinement)
// and one spending category, as the sync builds the set from `catRows`.
const ACCOUNT_TRANSFER = "cat-account-transfer";
const SAVINGS_TRANSFER = "cat-savings-transfer";
const INVESTMENT_TRANSFER = "cat-investment-transfer";
const GROCERIES = "cat-groceries";

const transferCategoryIds = new Set([ACCOUNT_TRANSFER, SAVINGS_TRANSFER, INVESTMENT_TRANSFER]);

describe("canRuleOverrideSystemCategory", () => {
  it("allows a rule that refines a detected transfer into the user's Savings Transfer", () => {
    // The prod case: Plaid tags the SoFi funding leg TRANSFER_OUT, the detector
    // assigns generic "Account transfer", and the user's "SoFi" rule should be
    // allowed to sharpen it — both are kind='transfer', so every cash-flow
    // aggregate behaves identically either way.
    expect(canRuleOverrideSystemCategory(SAVINGS_TRANSFER, transferCategoryIds)).toBe(true);
  });

  it("allows a rule that refines a detected transfer into the user's Investment Transfer", () => {
    expect(canRuleOverrideSystemCategory(INVESTMENT_TRANSFER, transferCategoryIds)).toBe(true);
  });

  it("REFUSES a rule pointing a detected transfer at a spending category", () => {
    // The invariant the detector's precedence exists to protect: allowing this
    // would make a real account-to-account transfer count as spending — the
    // migration-0060 class of bug.
    expect(canRuleOverrideSystemCategory(GROCERIES, transferCategoryIds)).toBe(false);
  });

  it("refuses an unresolvable rule target (renamed / archived category)", () => {
    // A rule naming a category the user has since renamed or archived resolves
    // to undefined. Failing closed keeps the detector's transfer exclusion
    // rather than silently stripping it.
    expect(canRuleOverrideSystemCategory(undefined, transferCategoryIds)).toBe(false);
    expect(canRuleOverrideSystemCategory(null, transferCategoryIds)).toBe(false);
  });

  it("refuses when the user has no transfer categories at all", () => {
    expect(canRuleOverrideSystemCategory(SAVINGS_TRANSFER, new Set())).toBe(false);
  });

  it("permits a no-op override onto the same generic category the detector chose", () => {
    // Harmless: the row keeps the same category, only category_source shifts
    // from 'system' to 'rule' (the user did author a rule for it).
    expect(canRuleOverrideSystemCategory(ACCOUNT_TRANSFER, transferCategoryIds)).toBe(true);
  });
});
