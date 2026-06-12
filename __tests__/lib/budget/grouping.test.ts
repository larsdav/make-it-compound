import { groupBudgetRows, isWealthRow, WEALTH_GROUP_LABEL, type BudgetGroup } from "@/lib/budget/grouping";
import type { FlowRole } from "@/lib/categories/flow-role";

type Row = { id: string; categories: { name: string; flow_role?: FlowRole | null } | null };

const row = (id: string, name: string, flow_role: FlowRole | null = null): Row => ({
  id,
  categories: { name, flow_role },
});

function group(label: string, groups: BudgetGroup<Row>[]) {
  return groups.find((g) => g.label === label);
}

describe("isWealthRow", () => {
  test("true for saving + investing, false otherwise", () => {
    expect(isWealthRow(row("a", "X", "saving"))).toBe(true);
    expect(isWealthRow(row("b", "X", "investing"))).toBe(true);
    expect(isWealthRow(row("c", "X", "debt_paydown"))).toBe(false);
    expect(isWealthRow(row("d", "X", null))).toBe(false);
    expect(isWealthRow({ categories: null })).toBe(false);
  });
});

describe("groupBudgetRows", () => {
  test("name-based rows land in their named bucket", () => {
    const groups = groupBudgetRows([row("r1", "Groceries"), row("r2", "Gas")]);
    expect(group("Food & Drink", groups)!.rows.map((r) => r.id)).toEqual(["r1"]);
    expect(group("Transportation", groups)!.rows.map((r) => r.id)).toEqual(["r2"]);
  });

  test("a flow_role=saving row groups into Future / wealth even with an off-taxonomy name", () => {
    // Renamed "Savings Transfer" → "Vanguard Brokerage": name matches nothing,
    // but flow_role routes it correctly (and NOT into Other).
    const groups = groupBudgetRows([row("r1", "Vanguard Brokerage", "investing")]);
    expect(group(WEALTH_GROUP_LABEL, groups)!.rows.map((r) => r.id)).toEqual(["r1"]);
    expect(group("Other", groups)!.rows).toEqual([]);
  });

  test("a wealth row is never double-counted in a name bucket", () => {
    // Even if a wealth category happens to be named "Groceries", flow_role wins
    // and it must not also appear under Food & Drink.
    const groups = groupBudgetRows([row("r1", "Groceries", "saving")]);
    expect(group("Food & Drink", groups)!.rows).toEqual([]);
    expect(group(WEALTH_GROUP_LABEL, groups)!.rows.map((r) => r.id)).toEqual(["r1"]);
  });

  test("Future / wealth is inserted directly before Other", () => {
    const groups = groupBudgetRows([row("r1", "Savings Transfer", "saving")]);
    const labels = groups.map((g) => g.label);
    expect(labels.indexOf(WEALTH_GROUP_LABEL)).toBe(labels.indexOf("Other") - 1);
  });

  test("no Future / wealth group when there are no wealth rows", () => {
    const groups = groupBudgetRows([row("r1", "Groceries")]);
    expect(group(WEALTH_GROUP_LABEL, groups)).toBeUndefined();
  });

  test("untaxonomied non-wealth rows fall into Other", () => {
    const groups = groupBudgetRows([row("r1", "Llama Insurance")]);
    expect(group("Other", groups)!.rows.map((r) => r.id)).toEqual(["r1"]);
  });

  test("rows within a group are sorted A-Z by category name", () => {
    const groups = groupBudgetRows([
      row("r1", "Restaurants"),
      row("r2", "Coffee"),
      row("r3", "Groceries"),
      row("o1", "Zebra Fund"),
      row("o2", "auto detailing"),
    ]);
    expect(group("Food & Drink", groups)!.rows.map((r) => r.categories!.name))
      .toEqual(["Coffee", "Groceries", "Restaurants"]);
    // Case-insensitive in the catch-all too.
    expect(group("Other", groups)!.rows.map((r) => r.categories!.name))
      .toEqual(["auto detailing", "Zebra Fund"]);
  });
});
