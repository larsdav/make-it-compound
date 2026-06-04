/**
 * Regression tests for GoalsDebtsManager's optimistic UI.
 *
 * Mirrors the AccountsManager test suite — same guarantees, same shape:
 *
 *   1. The rendered lists track the latest `goals` / `debts` props (the
 *      "no manual refresh needed" guarantee — covers router.refresh() and
 *      Realtime broadcasts).
 *
 *   2. Deletes hide rows optimistically WHILE the action is in flight.
 *      `useOptimistic` only applies inside a transition — the manager
 *      wraps the delete handler in startTransition, so a regression here
 *      (someone removing the transition) would re-break the bug we just
 *      fixed.
 *
 *   3. On server error, useOptimistic discards the change and the row
 *      reappears. On success, router.refresh() drives the parent prop
 *      update.
 */

import React from "react";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import GoalsDebtsManager from "@/app/(app)/app/goals/GoalsDebtsManager";

// ── Mocks ────────────────────────────────────────────────────────────────────
const mockRefresh = jest.fn();
jest.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: mockRefresh, push: jest.fn() }),
}));

const mockCreateGoal = jest.fn();
const mockUpdateGoal = jest.fn();
const mockDeleteGoal = jest.fn();
const mockCreateDebt = jest.fn();
const mockUpdateDebt = jest.fn();
const mockDeleteDebt = jest.fn();
jest.mock("@/app/(app)/actions", () => ({
  createGoal: (...a: unknown[]) => mockCreateGoal(...a),
  updateGoal: (...a: unknown[]) => mockUpdateGoal(...a),
  deleteGoal: (...a: unknown[]) => mockDeleteGoal(...a),
  createDebt: (...a: unknown[]) => mockCreateDebt(...a),
  updateDebt: (...a: unknown[]) => mockUpdateDebt(...a),
  deleteDebt: (...a: unknown[]) => mockDeleteDebt(...a),
}));

jest.mock("sonner", () => ({
  toast: { success: jest.fn(), error: jest.fn() },
}));

beforeAll(() => {
  Object.defineProperty(window, "confirm", { writable: true, value: () => true });
});

beforeEach(() => {
  jest.clearAllMocks();
});

// ── Fixtures ─────────────────────────────────────────────────────────────────
type Goal = Parameters<typeof GoalsDebtsManager>[0]["goals"][number];
type Debt = Parameters<typeof GoalsDebtsManager>[0]["debts"][number];

function makeGoal(over: Partial<Goal> = {}): Goal {
  return {
    id:                  over.id ?? "g1",
    name:                over.name ?? "Emergency fund",
    type:                over.type ?? "emergency_fund",
    target_amount_cents: over.target_amount_cents ?? 500_000,
    current_amount_cents: over.current_amount_cents ?? 100_000,
    target_date:         over.target_date ?? null,
    status:              over.status ?? "active",
    account_id:          over.account_id ?? null,
    starting_balance_cents: over.starting_balance_cents ?? null,
    account_balance_cents:  over.account_balance_cents ?? null,
    accounts:            over.accounts ?? null,
  };
}

function makeDebt(over: Partial<Debt> = {}): Debt {
  return {
    id:                     over.id ?? "d1",
    name:                   over.name ?? "Visa card",
    type:                   over.type ?? "credit_card",
    balance_cents:          over.balance_cents ?? 200_000,
    original_balance_cents: over.original_balance_cents ?? 400_000,
    apr_basis_points:       over.apr_basis_points ?? 2400,
    min_payment_cents:      over.min_payment_cents ?? 5_000,
    payoff_strategy:        over.payoff_strategy ?? "avalanche",
    treatment:              over.treatment ?? null,
    account_id:             over.account_id ?? null,
    account_balance_cents:  over.account_balance_cents ?? null,
    accounts:               over.accounts ?? null,
  };
}

// ── Tests ────────────────────────────────────────────────────────────────────
describe("GoalsDebtsManager — no-refresh + optimistic UI", () => {
  it("reflects new goals when the goals prop changes (no manual refresh)", () => {
    const { rerender } = render(
      <GoalsDebtsManager goals={[makeGoal({ id: "g1", name: "Vacation" })]} debts={[]} accounts={[]} />,
    );
    expect(screen.getByText("Vacation")).toBeInTheDocument();

    rerender(
      <GoalsDebtsManager
        goals={[makeGoal({ id: "g1", name: "Vacation" }), makeGoal({ id: "g2", name: "House fund" })]}
        debts={[]}
        accounts={[]}
      />,
    );
    expect(screen.getByText("Vacation")).toBeInTheDocument();
    expect(screen.getByText("House fund")).toBeInTheDocument();
  });

  it("reflects new debts when the debts prop changes (no manual refresh)", () => {
    const { rerender } = render(
      <GoalsDebtsManager goals={[]} debts={[makeDebt({ id: "d1", name: "Visa" })]} accounts={[]} />,
    );
    expect(screen.getByText("Visa")).toBeInTheDocument();

    rerender(
      <GoalsDebtsManager
        goals={[]}
        debts={[makeDebt({ id: "d1", name: "Visa" }), makeDebt({ id: "d2", name: "Car loan" })]}
        accounts={[]}
      />,
    );
    expect(screen.getByText("Visa")).toBeInTheDocument();
    expect(screen.getByText("Car loan")).toBeInTheDocument();
  });

  it("hides a goal optimistically while the delete is in flight", async () => {
    let resolveDelete: (v: { error?: string }) => void = () => {};
    mockDeleteGoal.mockReturnValueOnce(new Promise((r) => { resolveDelete = r; }));

    render(<GoalsDebtsManager goals={[makeGoal({ id: "g1", name: "Vacation" }), makeGoal({ id: "g2", name: "House fund" })]} debts={[]} accounts={[]} />);

    fireEvent.click(screen.getByLabelText("Delete goal Vacation"));

    await waitFor(() => {
      expect(screen.queryByText("Vacation")).not.toBeInTheDocument();
    });
    expect(screen.getByText("House fund")).toBeInTheDocument();
    expect(mockDeleteGoal).toHaveBeenCalledWith("g1");

    resolveDelete({});
  });

  it("hides a debt optimistically while the delete is in flight", async () => {
    let resolveDelete: (v: { error?: string }) => void = () => {};
    mockDeleteDebt.mockReturnValueOnce(new Promise((r) => { resolveDelete = r; }));

    render(<GoalsDebtsManager goals={[]} debts={[makeDebt({ id: "d1", name: "Visa" }), makeDebt({ id: "d2", name: "Car loan" })]} accounts={[]} />);

    fireEvent.click(screen.getByLabelText("Delete debt Visa"));

    await waitFor(() => {
      expect(screen.queryByText("Visa")).not.toBeInTheDocument();
    });
    expect(screen.getByText("Car loan")).toBeInTheDocument();
    expect(mockDeleteDebt).toHaveBeenCalledWith("d1");

    resolveDelete({});
  });

  it("keeps a goal gone after success + parent re-render", async () => {
    mockDeleteGoal.mockResolvedValueOnce({});
    const initial = [makeGoal({ id: "g1", name: "Vacation" }), makeGoal({ id: "g2", name: "House" })];
    const { rerender } = render(<GoalsDebtsManager goals={initial} debts={[]} accounts={[]} />);

    fireEvent.click(screen.getByLabelText("Delete goal Vacation"));
    await waitFor(() => expect(mockRefresh).toHaveBeenCalled());

    // Simulate the parent shipping down the fresh array.
    rerender(<GoalsDebtsManager goals={[initial[1]!]} debts={[]} accounts={[]} />);
    expect(screen.queryByText("Vacation")).not.toBeInTheDocument();
    expect(screen.getByText("House")).toBeInTheDocument();
  });

  it("snaps a debt back on server error", async () => {
    mockDeleteDebt.mockResolvedValueOnce({ error: "DB locked" });
    render(<GoalsDebtsManager goals={[]} debts={[makeDebt({ id: "d1", name: "Visa" })]} accounts={[]} />);

    fireEvent.click(screen.getByLabelText("Delete debt Visa"));

    await waitFor(() => expect(mockDeleteDebt).toHaveBeenCalled());
    await waitFor(() => {
      expect(screen.getByText("Visa")).toBeInTheDocument();
    });
    expect(mockRefresh).not.toHaveBeenCalled();
  });
});
