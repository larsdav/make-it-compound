/**
 * `categories.flow_role` — wealth-building reporting tag (migration 0061).
 *
 * ORTHOGONAL to `categories.kind`. `kind` is the cash-flow axis (in / out /
 * internal) that drives every savings-rate, safe-to-spend, and cash-flow
 * aggregate via [[lib/categories/system]]'s `transferExclusionClause`.
 * `flow_role` is a pure REPORTING classification — no aggregate reads it, so a
 * new value here can never break a cash-flow calculation.
 *
 * It answers "if a user is putting money toward a life goal, which bucket?":
 *   - 'saving'       — cash savings transfer (emergency / sinking fund)
 *   - 'investing'    — brokerage / retirement contribution
 *   - 'debt_paydown' — extra principal beyond the minimum payment
 *   - null           — no special role (the default for every row)
 *
 * CONTRACT: a category tagged with any of these that represents an INTERNAL
 * MOVE must ALSO be `kind='transfer'`, or savings-rate double-counts it as
 * spending (see migration 0060). The seed in [[lib/onboarding/default-categories]]
 * enforces this and a guard test asserts it.
 */

export const FLOW_ROLES = ["saving", "investing", "debt_paydown"] as const;
export type FlowRole = (typeof FLOW_ROLES)[number];

/** Roles that count toward the "wealth-building" rollup (saving + investing).
 *  `debt_paydown` is tracked but excluded — paying down debt grows net worth,
 *  but the rollup card is specifically about money set aside for the future. */
export const WEALTH_BUILDING_ROLES = ["saving", "investing"] as const satisfies readonly FlowRole[];

export function isFlowRole(v: unknown): v is FlowRole {
  return typeof v === "string" && (FLOW_ROLES as readonly string[]).includes(v);
}

/**
 * The cash-flow `kind` an internal-move flow_role implies, enforcing the
 * CONTRACT above. All three wealth-building roles (saving / investing /
 * debt_paydown) are internal money moves, so a category carrying one MUST be
 * `kind='transfer'` — otherwise the savings-rate + safe-to-spend aggregates
 * double-count it as spending (the migration-0060 bug). Write paths that set
 * `flow_role` should also write the returned kind.
 *
 * Returns `'transfer'` for any non-null FlowRole, `null` when the role is being
 * cleared (leave `kind` untouched — clearing the tag doesn't make a genuine
 * transfer stop being one).
 */
export function transferKindForFlowRole(
  flowRole: FlowRole | null | undefined,
): "transfer" | null {
  return flowRole ? "transfer" : null;
}
