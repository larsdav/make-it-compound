/**
 * Default merchant rules seeded for every new user on first sign-in.
 *
 * Each rule maps a substring (`pattern`, case-insensitive contains-match)
 * to one of the default category names from `default-categories.ts`. Plaid
 * sync consults these rules BEFORE invoking the Workers AI classifier —
 * a match short-circuits the AI call, saving inference cost AND giving the
 * user immediately-correct categorization on their first sync.
 *
 * Patterns are conservative: only merchants where the name strongly
 * implies one category. Ambiguous brands (UBER → Rideshare or Eats?
 * COSTCO → Groceries or Shopping?) are intentionally omitted.
 *
 * Users can edit / delete these rules under Settings → Rules; further
 * personal rules they add live alongside these.
 */

import type { D1Database } from "@cloudflare/workers-types";

export interface DefaultRule {
  pattern: string;
  categoryName: string; // must match a name in DEFAULT_CATEGORIES
}

export const DEFAULT_CATEGORY_RULES: ReadonlyArray<DefaultRule> = [
  // Coffee
  { pattern: "STARBUCKS",  categoryName: "Coffee" },
  { pattern: "DUNKIN",     categoryName: "Coffee" },
  { pattern: "DUTCH BROS", categoryName: "Coffee" },
  { pattern: "CARIBOU COFFEE", categoryName: "Coffee" },

  // Groceries — chain supermarkets + warehouse clubs (most spend at Costco /
  // Sam's is food + household, so groceries is the right default; users who
  // shop them mostly for general merchandise can override per-transaction).
  { pattern: "WHOLE FOODS", categoryName: "Groceries" },
  { pattern: "TRADER JOE",  categoryName: "Groceries" },
  { pattern: "KROGER",      categoryName: "Groceries" },
  { pattern: "ALDI",        categoryName: "Groceries" },
  { pattern: "COSTCO",      categoryName: "Groceries" },
  { pattern: "SAM'S CLUB",  categoryName: "Groceries" },
  { pattern: "SAMS CLUB",   categoryName: "Groceries" },
  { pattern: "BJ'S WHOLESALE", categoryName: "Groceries" },
  { pattern: "BJS WHOLESALE",  categoryName: "Groceries" },
  { pattern: "PUBLIX",      categoryName: "Groceries" },
  { pattern: "SAFEWAY",     categoryName: "Groceries" },
  { pattern: "WEGMANS",     categoryName: "Groceries" },
  { pattern: "ALBERTSONS",  categoryName: "Groceries" },
  { pattern: "FOOD LION",   categoryName: "Groceries" },
  { pattern: "HARRIS TEETER", categoryName: "Groceries" },
  { pattern: "GIANT EAGLE", categoryName: "Groceries" },
  { pattern: "HY-VEE",      categoryName: "Groceries" },
  { pattern: "HYVEE",       categoryName: "Groceries" },
  { pattern: "MEIJER",      categoryName: "Groceries" },
  { pattern: "STOP & SHOP", categoryName: "Groceries" },
  { pattern: "H-E-B",       categoryName: "Groceries" },
  { pattern: "SPROUTS",     categoryName: "Groceries" },
  { pattern: "FRESH MARKET", categoryName: "Groceries" },
  { pattern: "WINCO",       categoryName: "Groceries" },

  // Shopping — general-merchandise big-box + e-commerce. Amazon goes here
  // (intentionally not a dedicated category — purchases there span food,
  // personal care, electronics, household).
  { pattern: "WALMART",    categoryName: "Shopping" },
  { pattern: "TARGET",     categoryName: "Shopping" },
  { pattern: "AMAZON",     categoryName: "Shopping" },
  { pattern: "AMZN MKTP",  categoryName: "Shopping" },
  { pattern: "AMZN",       categoryName: "Shopping" },
  { pattern: "EBAY",       categoryName: "Shopping" },
  { pattern: "ETSY",       categoryName: "Shopping" },
  { pattern: "WAYFAIR",    categoryName: "Shopping" },
  { pattern: "BEST BUY",   categoryName: "Shopping" },
  { pattern: "HOME DEPOT", categoryName: "Shopping" },
  { pattern: "LOWE'S",     categoryName: "Shopping" },
  { pattern: "LOWES",      categoryName: "Shopping" },
  { pattern: "IKEA",       categoryName: "Shopping" },
  { pattern: "KOHL'S",     categoryName: "Shopping" },
  { pattern: "KOHLS",      categoryName: "Shopping" },
  { pattern: "MACY'S",     categoryName: "Shopping" },
  { pattern: "MACYS",      categoryName: "Shopping" },
  { pattern: "NORDSTROM",  categoryName: "Shopping" },
  { pattern: "TJ MAXX",    categoryName: "Shopping" },
  { pattern: "TJMAXX",     categoryName: "Shopping" },
  { pattern: "MARSHALLS",  categoryName: "Shopping" },
  { pattern: "ROSS DRESS", categoryName: "Shopping" },
  { pattern: "OLD NAVY",   categoryName: "Shopping" },

  // Restaurants — fast-food + casual chains
  { pattern: "CHIPOTLE",       categoryName: "Restaurants" },
  { pattern: "MCDONALD",       categoryName: "Restaurants" },
  { pattern: "PANERA",         categoryName: "Restaurants" },
  { pattern: "SUBWAY",         categoryName: "Restaurants" },
  { pattern: "TACO BELL",      categoryName: "Restaurants" },
  { pattern: "WENDY'S",        categoryName: "Restaurants" },
  { pattern: "WENDYS",         categoryName: "Restaurants" },
  { pattern: "BURGER KING",    categoryName: "Restaurants" },
  { pattern: "CHICK-FIL-A",    categoryName: "Restaurants" },
  { pattern: "CHICK FIL A",    categoryName: "Restaurants" },
  { pattern: "DOMINO",         categoryName: "Restaurants" },
  { pattern: "PIZZA HUT",      categoryName: "Restaurants" },
  { pattern: "PAPA JOHN",      categoryName: "Restaurants" },
  { pattern: "OLIVE GARDEN",   categoryName: "Restaurants" },
  { pattern: "APPLEBEE",       categoryName: "Restaurants" },
  { pattern: "CULVER'S",       categoryName: "Restaurants" },
  { pattern: "CULVERS",        categoryName: "Restaurants" },
  { pattern: "CHEESECAKE FACTORY", categoryName: "Restaurants" },
  { pattern: "DOORDASH",       categoryName: "Restaurants" },
  { pattern: "GRUBHUB",        categoryName: "Restaurants" },
  { pattern: "UBER EATS",      categoryName: "Restaurants" },

  // Streaming
  { pattern: "NETFLIX",     categoryName: "Streaming" },
  { pattern: "SPOTIFY",     categoryName: "Streaming" },
  { pattern: "HULU",        categoryName: "Streaming" },
  { pattern: "DISNEY PLUS", categoryName: "Streaming" },
  { pattern: "DISNEY+",     categoryName: "Streaming" },
  { pattern: "APPLE TV",    categoryName: "Streaming" },
  { pattern: "PARAMOUNT+",  categoryName: "Streaming" },
  { pattern: "MAX.COM",     categoryName: "Streaming" },
  { pattern: "PEACOCK",     categoryName: "Streaming" },
  { pattern: "YOUTUBE PREMIUM", categoryName: "Streaming" },

  // Rideshare — UBER alone is ambiguous (Eats vs Trip), pin to "UBER TRIP"
  { pattern: "UBER TRIP", categoryName: "Rideshare" },
  { pattern: "LYFT",      categoryName: "Rideshare" },

  // Gas — chains + convenience-store/gas hybrids (Kwik Trip, Casey's,
  // Sheetz, Wawa) sell food too but the primary spend is gas.
  { pattern: "SHELL",       categoryName: "Gas" },
  { pattern: "EXXON",       categoryName: "Gas" },
  { pattern: "CHEVRON",     categoryName: "Gas" },
  { pattern: "MOBIL",       categoryName: "Gas" },
  { pattern: "MARATHON",    categoryName: "Gas" },
  { pattern: "SUNOCO",      categoryName: "Gas" },
  { pattern: "VALERO",      categoryName: "Gas" },
  { pattern: "PHILLIPS 66", categoryName: "Gas" },
  { pattern: "CITGO",       categoryName: "Gas" },
  { pattern: "ARCO",        categoryName: "Gas" },
  { pattern: "SPEEDWAY",    categoryName: "Gas" },
  { pattern: "KWIK TRIP",   categoryName: "Gas" },
  { pattern: "CASEY'S",     categoryName: "Gas" },
  { pattern: "CASEYS",      categoryName: "Gas" },
  { pattern: "SHEETZ",      categoryName: "Gas" },
  { pattern: "WAWA",        categoryName: "Gas" },
  { pattern: "QUIKTRIP",    categoryName: "Gas" },
  { pattern: "RACETRAC",    categoryName: "Gas" },
  { pattern: "BUC-EE",      categoryName: "Gas" },
  { pattern: "BUCEES",      categoryName: "Gas" },

  // Pharmacy
  { pattern: "WALGREENS",  categoryName: "Pharmacy" },
  { pattern: "RITE AID",   categoryName: "Pharmacy" },

  // Travel — flights + hotels + the big rideshare/transit edge cases
  { pattern: "UNITED AIRLINES",   categoryName: "Travel" },
  { pattern: "DELTA AIR",         categoryName: "Travel" },
  { pattern: "AMERICAN AIRLINES", categoryName: "Travel" },
  { pattern: "SOUTHWEST",         categoryName: "Travel" },
  { pattern: "JETBLUE",           categoryName: "Travel" },
  { pattern: "ALASKA AIR",        categoryName: "Travel" },
  { pattern: "FRONTIER AIR",      categoryName: "Travel" },
  { pattern: "SPIRIT AIR",        categoryName: "Travel" },
  { pattern: "MARRIOTT",          categoryName: "Travel" },
  { pattern: "HILTON",            categoryName: "Travel" },
  { pattern: "HYATT",             categoryName: "Travel" },
  { pattern: "AIRBNB",            categoryName: "Travel" },
  { pattern: "VRBO",              categoryName: "Travel" },
  { pattern: "EXPEDIA",           categoryName: "Travel" },
  { pattern: "BOOKING.COM",       categoryName: "Travel" },
  { pattern: "PRICELINE",         categoryName: "Travel" },
] as const;

/**
 * Set of every default pattern, for the delete path to recognize when a
 * user is removing a seeded rule (→ write a tombstone so it doesn't
 * re-seed) vs. one of their own (→ no tombstone needed).
 */
export const DEFAULT_RULE_PATTERNS: ReadonlySet<string> = new Set(
  DEFAULT_CATEGORY_RULES.map((r) => r.pattern),
);

/**
 * Idempotent seed — inserts each default rule only when no rule with the
 * same (user_id, pattern) already exists. Run AFTER seedDefaultCategories
 * so the category rows are findable by name.
 */
export async function seedDefaultCategoryRules(
  userId: string,
  db: D1Database,
): Promise<{ inserted: number }> {
  // Map category name → id for this user. Active only — a re-seeded rule
  // must not point at a category the user archived.
  const { results: cats } = await db
    .prepare("SELECT id, name FROM categories WHERE user_id = ? AND is_archived = 0")
    .bind(userId)
    .all<{ id: string; name: string }>();
  const nameToId = new Map((cats ?? []).map((c) => [c.name, c.id]));

  // Existing rule patterns for this user.
  const { results: existingRules } = await db
    .prepare("SELECT pattern FROM category_rules WHERE user_id = ?")
    .bind(userId)
    .all<{ pattern: string }>();
  const existing = new Set((existingRules ?? []).map((r) => r.pattern));

  // Patterns the user has explicitly deleted (migration 0075). Without this
  // the seed re-inserts a default the moment its row is gone — i.e. on the
  // very next login after the user deletes it. Tombstoned patterns stay gone.
  const { results: dismissedRows } = await db
    .prepare("SELECT pattern FROM dismissed_default_rules WHERE user_id = ?")
    .bind(userId)
    .all<{ pattern: string }>();
  const dismissed = new Set((dismissedRows ?? []).map((r) => r.pattern));

  const toInsert = DEFAULT_CATEGORY_RULES.filter(
    (r) =>
      !existing.has(r.pattern) &&
      !dismissed.has(r.pattern) &&
      nameToId.has(r.categoryName),
  );
  if (toInsert.length === 0) return { inserted: 0 };

  const stmts = toInsert.map((r) =>
    db
      .prepare(
        "INSERT INTO category_rules (id, user_id, pattern, match_type, category_id) " +
        "VALUES (?, ?, ?, 'contains', ?)",
      )
      .bind(crypto.randomUUID(), userId, r.pattern, nameToId.get(r.categoryName)!),
  );
  await db.batch(stmts);
  return { inserted: toInsert.length };
}
