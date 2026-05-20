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

  // Groceries
  { pattern: "WHOLE FOODS", categoryName: "Groceries" },
  { pattern: "TRADER JOE",  categoryName: "Groceries" },
  { pattern: "KROGER",      categoryName: "Groceries" },
  { pattern: "ALDI",        categoryName: "Groceries" },

  // Restaurants
  { pattern: "CHIPOTLE",  categoryName: "Restaurants" },
  { pattern: "MCDONALD",  categoryName: "Restaurants" },
  { pattern: "PANERA",    categoryName: "Restaurants" },

  // Streaming
  { pattern: "NETFLIX",     categoryName: "Streaming" },
  { pattern: "SPOTIFY",     categoryName: "Streaming" },
  { pattern: "HULU",        categoryName: "Streaming" },
  { pattern: "DISNEY PLUS", categoryName: "Streaming" },

  // Amazon — Plaid normalizes most as "Amazon" or "AMZN Mktp"
  { pattern: "AMAZON",    categoryName: "Amazon" },
  { pattern: "AMZN MKTP", categoryName: "Amazon" },

  // Rideshare — UBER alone is ambiguous (Eats vs Trip), pin to "UBER TRIP"
  { pattern: "UBER TRIP", categoryName: "Rideshare" },
  { pattern: "LYFT",      categoryName: "Rideshare" },

  // Gas
  { pattern: "SHELL",   categoryName: "Gas" },
  { pattern: "EXXON",   categoryName: "Gas" },
  { pattern: "CHEVRON", categoryName: "Gas" },

  // Pharmacy
  { pattern: "CVS",       categoryName: "Pharmacy" },
  { pattern: "WALGREENS", categoryName: "Pharmacy" },

  // Travel — flights + hotels + the big rideshare/transit edge cases
  { pattern: "UNITED AIRLINES",   categoryName: "Travel" },
  { pattern: "DELTA AIR",         categoryName: "Travel" },
  { pattern: "AMERICAN AIRLINES", categoryName: "Travel" },
  { pattern: "SOUTHWEST",         categoryName: "Travel" },
  { pattern: "JETBLUE",           categoryName: "Travel" },
  { pattern: "ALASKA AIR",        categoryName: "Travel" },
  { pattern: "MARRIOTT",          categoryName: "Travel" },
  { pattern: "HILTON",            categoryName: "Travel" },
  { pattern: "HYATT",             categoryName: "Travel" },
  { pattern: "AIRBNB",            categoryName: "Travel" },
  { pattern: "VRBO",              categoryName: "Travel" },
  { pattern: "EXPEDIA",           categoryName: "Travel" },
  { pattern: "BOOKING.COM",       categoryName: "Travel" },
] as const;

/**
 * Idempotent seed — inserts each default rule only when no rule with the
 * same (user_id, pattern) already exists. Run AFTER seedDefaultCategories
 * so the category rows are findable by name.
 */
export async function seedDefaultCategoryRules(
  userId: string,
  db: D1Database,
): Promise<{ inserted: number }> {
  // Map category name → id for this user.
  const { results: cats } = await db
    .prepare("SELECT id, name FROM categories WHERE user_id = ?")
    .bind(userId)
    .all<{ id: string; name: string }>();
  const nameToId = new Map((cats ?? []).map((c) => [c.name, c.id]));

  // Existing rule patterns for this user.
  const { results: existingRules } = await db
    .prepare("SELECT pattern FROM category_rules WHERE user_id = ?")
    .bind(userId)
    .all<{ pattern: string }>();
  const existing = new Set((existingRules ?? []).map((r) => r.pattern));

  const toInsert = DEFAULT_CATEGORY_RULES.filter(
    (r) => !existing.has(r.pattern) && nameToId.has(r.categoryName),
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
