/**
 * Plaid Personal Finance Category -> 50/30/20 bucket mapping.
 *
 * Mirrors lib/categories/pfc-mapping.ts's rationale (Plaid's own classifier
 * beats a general fast model on the common cases, and it's already in the
 * synced row — migration 0140 persists pfc_primary/pfc_detailed/pfc_confidence
 * on `transactions` for exactly this lazy read-time use). This is the
 * 50/30/20-specific version: 50/30/20 is the ONE budget method with a FIXED
 * three-bucket taxonomy, so a static PFC->bucket table is possible the same
 * way it is for system categories. zero_based/envelope/custom buckets are
 * user-defined — there's no fixed target to map PFC onto, so this pattern
 * does NOT extend to those methods.
 *
 * Deliberately conservative:
 *   - Only maps to 'needs' and 'wants' — never 'savings'. Whether a spend
 *     counts toward "savings & debt" depends on account/transfer context a
 *     bare PFC code can't reliably signal; a wrong savings guess would
 *     silently inflate someone's savings rate.
 *   - Caller gates this on Plaid's OWN confidence_level being VERY_HIGH
 *     (lib/budget-methods/fifty-thirty-twenty/categorize.ts) — the most
 *     conservative threshold, since a wrong 50/30/20 bucket assignment is
 *     less correctable than a wrong system category (no per-bucket "make a
 *     rule" pill today).
 */

import type { FiftyThirtyTwentyBucket } from "@/lib/budget-methods/types";

const DETAILED_TO_BUCKET: Record<string, FiftyThirtyTwentyBucket> = {
  // Needs — rent/utilities, groceries, transportation to get to work, minimum
  // debt/insurance obligations.
  "RENT_AND_UTILITIES_RENT":             "needs",
  "RENT_AND_UTILITIES_GAS_AND_ELECTRICITY": "needs",
  "RENT_AND_UTILITIES_WATER":             "needs",
  "RENT_AND_UTILITIES_SEWAGE_AND_WASTE_MANAGEMENT": "needs",
  "RENT_AND_UTILITIES_INTERNET_AND_CABLE": "needs",
  "RENT_AND_UTILITIES_TELEPHONE":          "needs",
  "RENT_AND_UTILITIES_OTHER_UTILITIES":    "needs",
  "FOOD_AND_DRINK_GROCERIES":              "needs",
  "TRANSPORTATION_GAS":                   "needs",
  "TRANSPORTATION_PUBLIC_TRANSIT":        "needs",
  "TRANSPORTATION_TOLLS":                 "needs",
  "MEDICAL_PHARMACIES_AND_SUPPLEMENTS":   "needs",

  // Wants — dining out, entertainment, shopping, travel.
  "FOOD_AND_DRINK_RESTAURANT":             "wants",
  "FOOD_AND_DRINK_FAST_FOOD":              "wants",
  "FOOD_AND_DRINK_COFFEE":                 "wants",
  "FOOD_AND_DRINK_BEER_WINE_AND_LIQUOR":   "wants",
  "FOOD_AND_DRINK_VENDING_MACHINES":       "wants",
  "TRANSPORTATION_TAXIS_AND_RIDE_SHARES":  "wants",
  "ENTERTAINMENT_VIDEO_AND_AUDIO_MEDIA":   "wants",
  "ENTERTAINMENT_MUSIC_AND_AUDIO":         "wants",
  "ENTERTAINMENT_TV_AND_MOVIES":           "wants",
  "ENTERTAINMENT_SPORTING_EVENTS_AMUSEMENT_PARKS_AND_MUSEUMS": "wants",
  "ENTERTAINMENT_OTHER_ENTERTAINMENT":     "wants",
  "PERSONAL_CARE_HAIR_AND_BEAUTY":         "wants",
  "PERSONAL_CARE_GYMS_AND_FITNESS_CENTERS": "wants",
  "TRAVEL_FLIGHTS":                        "wants",
  "TRAVEL_LODGING":                        "wants",
  "TRAVEL_RENTAL_CARS":                    "wants",
};

const PRIMARY_TO_BUCKET: Record<string, FiftyThirtyTwentyBucket> = {
  // Only unambiguous bare-primary fallbacks; everything else falls through
  // to AI (or stays for manual review) rather than risk a wrong bucket.
  "GENERAL_MERCHANDISE": "wants",
  "TRAVEL":              "wants",
};

/**
 * Resolve a Plaid PFC pair to a 50/30/20 bucket. Returns null when there's no
 * confident static mapping — the caller (categorize.ts) falls through to AI.
 * Never returns 'savings' (see file header).
 */
export function resolveFiftyThirtyTwentyPfc(
  pfcPrimary:  string | null | undefined,
  pfcDetailed: string | null | undefined,
): FiftyThirtyTwentyBucket | null {
  const detailed = pfcDetailed?.toUpperCase() ?? "";
  const primary  = pfcPrimary?.toUpperCase()  ?? "";
  return DETAILED_TO_BUCKET[detailed] ?? PRIMARY_TO_BUCKET[primary] ?? null;
}
