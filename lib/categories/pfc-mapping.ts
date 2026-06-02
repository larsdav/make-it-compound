/**
 * Plaid Personal Finance Category → user category mapping.
 *
 * Plaid already runs a per-bank classifier on every transaction it returns
 * (`personal_finance_category.primary` and `.detailed`). For the common
 * case this signal beats a general 3B LLM at the same task and costs us
 * nothing — it's already in the webhook payload. This module turns that
 * signal into a category_id by matching on the user's category NAMES.
 *
 * Lookup order at sync time (now):
 *   1. detectSystemCategory — interest / transfers / CC payments
 *   2. category_rules       — user has previously corrected this merchant
 *   3. resolvePfc           — Plaid's own classification, this module
 *   4. AI                   — only when 1-3 all miss
 *
 * Step 3 covers ~70-80% of incoming rows on accounts with PFC data, which
 * cuts AI volume by an order of magnitude and removes a class of bugs
 * where the AI flipped between guesses on resync.
 *
 * Default category names below match lib/onboarding/default-categories.ts.
 * Users who renamed their categories simply fall through to AI as before
 * — no migration, no schema change, fully opt-out by edit.
 */

/**
 * Plaid PFC detailed → preferred user category name.
 *
 * Detailed wins over primary so "FOOD_AND_DRINK_GROCERIES" maps to
 * Groceries and "FOOD_AND_DRINK_RESTAURANT" to Restaurants without
 * lumping them. Source of the PFC taxonomy:
 *   https://plaid.com/docs/api/products/transactions/#categories
 */
const DETAILED_TO_NAME: Record<string, string> = {
  // Income subtypes
  "INCOME_WAGES":                       "Paycheck",
  "INCOME_DIVIDENDS":                   "Other Income",
  "INCOME_INTEREST_EARNED":             "Other Income",
  "INCOME_RETIREMENT_PENSION":          "Other Income",
  "INCOME_TAX_REFUND":                  "Other Income",
  "INCOME_UNEMPLOYMENT":                "Other Income",
  "INCOME_OTHER_INCOME":                "Other Income",

  // Bank fees — map to Uncategorized so they skip AI (which tends to
  // misclassify "ANNUAL MEMBERSHIP FEE" as income on credit accounts).
  "BANK_FEES_ANNUAL_FEE":               "Uncategorized",
  "BANK_FEES_ATM_FEES":                 "Uncategorized",
  "BANK_FEES_FOREIGN_TRANSACTION_FEES": "Uncategorized",
  "BANK_FEES_INSUFFICIENT_FUNDS":       "Uncategorized",
  "BANK_FEES_OVERDRAFT_FEES":           "Uncategorized",
  "BANK_FEES_OTHER_BANK_FEES":          "Uncategorized",

  // Food & drink
  "FOOD_AND_DRINK_GROCERIES":           "Groceries",
  "FOOD_AND_DRINK_COFFEE":              "Coffee",
  "FOOD_AND_DRINK_RESTAURANT":          "Restaurants",
  "FOOD_AND_DRINK_FAST_FOOD":           "Restaurants",
  "FOOD_AND_DRINK_BEER_WINE_AND_LIQUOR":"Restaurants",
  "FOOD_AND_DRINK_VENDING_MACHINES":    "Restaurants",
  "FOOD_AND_DRINK_OTHER_FOOD_AND_DRINK":"Restaurants",

  // Transportation
  "TRANSPORTATION_GAS":                 "Gas",
  "TRANSPORTATION_TAXIS_AND_RIDE_SHARES":"Rideshare",
  "TRANSPORTATION_PUBLIC_TRANSIT":      "Travel",
  "TRANSPORTATION_TOLLS":               "Gas",
  "TRANSPORTATION_PARKING":             "Gas",

  // Rent & utilities
  "RENT_AND_UTILITIES_RENT":            "Rent / Mortgage",
  "RENT_AND_UTILITIES_INTERNET_AND_CABLE":"Internet / Phone",
  "RENT_AND_UTILITIES_TELEPHONE":       "Internet / Phone",
  "RENT_AND_UTILITIES_GAS_AND_ELECTRICITY":"Utilities",
  "RENT_AND_UTILITIES_WATER":           "Utilities",
  "RENT_AND_UTILITIES_SEWAGE_AND_WASTE_MANAGEMENT":"Utilities",
  "RENT_AND_UTILITIES_OTHER_UTILITIES": "Utilities",

  // Personal care
  "PERSONAL_CARE_HAIR_AND_BEAUTY":      "Personal Care",
  "PERSONAL_CARE_LAUNDRY_AND_DRY_CLEANING":"Personal Care",
  "PERSONAL_CARE_GYMS_AND_FITNESS_CENTERS":"Gym",
  "PERSONAL_CARE_OTHER_PERSONAL_CARE":  "Personal Care",

  // Medical — Pharmacy is the closest default; everything else is too
  // varied (copays, lab work, specialist) to safely default. Leave the
  // generic medical bucket to AI / the user.
  "MEDICAL_PHARMACIES_AND_SUPPLEMENTS": "Pharmacy",

  // Entertainment
  "ENTERTAINMENT_VIDEO_AND_AUDIO_MEDIA":"Streaming",
  "ENTERTAINMENT_MUSIC_AND_AUDIO":      "Streaming",
  "ENTERTAINMENT_TV_AND_MOVIES":        "Streaming",
  "ENTERTAINMENT_CASINOS_AND_GAMBLING": "Entertainment",
  "ENTERTAINMENT_SPORTING_EVENTS_AMUSEMENT_PARKS_AND_MUSEUMS":"Entertainment",
  "ENTERTAINMENT_OTHER_ENTERTAINMENT":  "Entertainment",

  // Travel
  "TRAVEL_FLIGHTS":                     "Travel",
  "TRAVEL_LODGING":                     "Travel",
  "TRAVEL_RENTAL_CARS":                 "Travel",
  "TRAVEL_GAS":                         "Gas",
  "TRAVEL_OTHER_TRAVEL":                "Travel",
};

/**
 * Plaid PFC primary → fallback user category name. Used when the detailed
 * code has no specific mapping (or is missing). Coarser bucket — only
 * mapped when the primary unambiguously means one thing in the default
 * category set.
 */
const PRIMARY_TO_NAME: Record<string, string> = {
  "INCOME":                "Other Income",       // detailed should usually win, but a bare "INCOME" is income
  "GENERAL_MERCHANDISE":   "Shopping",
  "TRAVEL":                "Travel",
  // Deliberately NOT mapped — too varied to safely default:
  //   BANK_FEES (could be Banking / Other / various; nothing in the default
  //              set is a clean fit and a wrong guess would mis-bucket
  //              forecasts), MEDICAL, GENERAL_SERVICES, HOME_IMPROVEMENT,
  //   GOVERNMENT_AND_NON_PROFIT, PERSONAL_CARE (subtypes mapped above; bare
  //   primary is too generic), ENTERTAINMENT (let detailed win — primary
  //   alone is ambiguous between Streaming and Entertainment), FOOD_AND_DRINK
  //   (detailed wins; bare primary is ambiguous between Groceries and
  //   Restaurants).
  //
  // TRANSFER_IN / TRANSFER_OUT / LOAN_PAYMENTS are intentionally absent —
  // detectSystemCategory handles those upstream, so this map never sees
  // them.
};

// Income-bucket category names — must only apply to inflows (amount_cents < 0).
// Plaid PFC occasionally tags ordinary merchant charges (e.g. an Anthropic
// $20/mo subscription on a credit card) as primary=INCOME, which would
// otherwise mis-bucket a real expense into Other Income.
// Exported so sync.ts can run the same guard against AI-assigned categories.
export const INCOME_CATEGORY_NAMES = new Set(["Paycheck", "Other Income"]);
/** @internal — alias kept for the sign-guard inside resolvePfc */
const INCOME_TARGET_NAMES = INCOME_CATEGORY_NAMES;

/**
 * Resolve a Plaid PFC pair to a user category id.
 *
 * `categoryIdByName` is the user's name→id table built once per sync. The
 * caller (sync) already has it. Returns null when:
 *   - no PFC available (caller falls through to AI)
 *   - the mapped name isn't one of the user's categories (renamed)
 *   - the PFC says income but the amount is an outflow (or vice-versa)
 */
export function resolvePfc(
  pfcPrimary:        string | null | undefined,
  pfcDetailed:       string | null | undefined,
  categoryIdByName:  Map<string, string>,
  amountCents?:      number | null,
): { categoryId: string; categoryName: string } | null {
  const detailed = pfcDetailed?.toUpperCase() ?? "";
  const primary  = pfcPrimary?.toUpperCase() ?? "";

  const targetName = DETAILED_TO_NAME[detailed] ?? PRIMARY_TO_NAME[primary];
  if (!targetName) return null;

  // Sign guard. Plaid convention: positive = outflow, negative = inflow.
  // If the caller passed amountCents, refuse income mappings on outflows
  // and refuse expense mappings on inflows — let AI take the next shot.
  if (typeof amountCents === "number" && amountCents !== 0) {
    const isInflow = amountCents < 0;
    const isIncomeTarget = INCOME_TARGET_NAMES.has(targetName);
    if (isIncomeTarget !== isInflow) return null;
  }

  const id = categoryIdByName.get(targetName);
  if (!id) return null;
  return { categoryId: id, categoryName: targetName };
}

/**
 * Diagnostic helper used by tests + the planned `/admin/categorization`
 * page. Returns the static mapping so we can spot-check coverage.
 */
export function pfcMappingForDebug(): {
  detailed: Record<string, string>;
  primary:  Record<string, string>;
} {
  return { detailed: { ...DETAILED_TO_NAME }, primary: { ...PRIMARY_TO_NAME } };
}
