/**
 * Budget category grouping for the budget editor.
 *
 * Everyday-spending buckets match by category NAME (a fixed taxonomy). The
 * "Future / wealth" bucket is special: it matches on `categories.flow_role`
 * ('saving' | 'investing'), NOT by name, so it survives a user renaming their
 * "Savings Transfer" category to "Vanguard" and still groups correctly. This is
 * the migration-0060 lesson applied to UI grouping: never key money-semantics on
 * a display name.
 *
 * Pure + dependency-free so it's unit-testable in isolation from the React tree.
 */

import type { FlowRole } from "@/lib/categories/flow-role";

export interface GroupableRow {
  categories: { name: string; flow_role?: FlowRole | null } | null;
}

export interface NameGroup { label: string; names: string[] }
export interface BudgetGroup<T> { label: string; rows: T[] }

export const WEALTH_GROUP_LABEL = "Future / wealth";

/** Name-based buckets. "Other" is the catch-all and must stay last. */
export const BUDGET_GROUPS: NameGroup[] = [
  { label: "Housing",        names: ["Rent / Mortgage", "Utilities", "Internet / Phone"] },
  { label: "Food & Drink",   names: ["Groceries", "Restaurants", "Coffee"] },
  { label: "Transportation", names: ["Gas", "Car Payment", "Rideshare"] },
  { label: "Health",         names: ["Health Insurance", "Pharmacy"] },
  { label: "Shopping",       names: ["Shopping", "Amazon"] },
  { label: "Entertainment",  names: ["Streaming", "Entertainment"] },
  { label: "Personal",       names: ["Gym", "Personal Care"] },
  { label: "Other",          names: [] },
];

/** True when a row's category is tagged as wealth-building (saving/investing). */
export function isWealthRow(row: GroupableRow): boolean {
  return row.categories?.flow_role === "saving" || row.categories?.flow_role === "investing";
}

/**
 * Bucket budget rows into labeled groups. Wealth rows are pulled out FIRST and
 * excluded from both the name buckets and the "Other" catch-all, so a row never
 * appears twice. The "Future / wealth" group is inserted just before "Other"
 * (only when non-empty). Within a name bucket, the last row for a given name
 * wins (mirrors the original `byName` map semantics). Rows within every group
 * are sorted A-Z by category name.
 */
export function groupBudgetRows<T extends GroupableRow>(
  rows: T[],
  groups: NameGroup[] = BUDGET_GROUPS,
): BudgetGroup<T>[] {
  const wealthRows = rows.filter(isWealthRow);

  const byName: Record<string, T> = {};
  for (const r of rows) {
    if (isWealthRow(r)) continue;
    if (r.categories?.name) byName[r.categories.name] = r;
  }

  const assigned = new Set(groups.flatMap((g) => g.names));
  const out: BudgetGroup<T>[] = groups.map((g) => ({
    label: g.label,
    rows:  g.names.map((n) => byName[n]).filter(Boolean) as T[],
  }));

  const other = out.find((g) => g.label === "Other");
  if (other) {
    other.rows.push(
      ...rows.filter((r) => !isWealthRow(r) && r.categories && !assigned.has(r.categories.name)),
    );
  }

  if (wealthRows.length > 0) {
    const otherIdx = out.findIndex((g) => g.label === "Other");
    const at = otherIdx === -1 ? out.length : otherIdx;
    out.splice(at, 0, { label: WEALTH_GROUP_LABEL, rows: wealthRows });
  }

  for (const g of out) {
    g.rows.sort((a, b) =>
      (a.categories?.name ?? "").localeCompare(b.categories?.name ?? "", undefined, { sensitivity: "base" }),
    );
  }

  return out;
}
