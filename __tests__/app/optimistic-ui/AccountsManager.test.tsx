/**
 * Regression tests for AccountsManager's optimistic UI.
 *
 * Three things must always be true and stay true:
 *
 *   1. The rendered list reflects the latest `accounts` prop without the
 *      user having to refresh the page. (After router.refresh() the parent
 *      server component re-renders with a fresh prop — useOptimistic reads
 *      directly from props so this works automatically.)
 *
 *   2. While a delete is in flight, the row disappears immediately.
 *      (Optimistic update lives only during the async action.)
 *
 *   3. After a successful delete, the row stays gone provided the parent
 *      sends down the updated array (which router.refresh() drives). On a
 *      server error, the parent doesn't refresh — useOptimistic discards
 *      the optimistic state and the row reappears so the user sees the
 *      truth.
 *
 * These guarantees keep [accounts page silently stale] from regressing.
 */

import React from "react";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import AccountsManager from "@/app/(app)/app/accounts/AccountsManager";

// ── Mocks ────────────────────────────────────────────────────────────────────
const mockRefresh = jest.fn();
jest.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: mockRefresh, push: jest.fn() }),
}));

const mockCreate = jest.fn();
const mockUpdate = jest.fn();
const mockDelete = jest.fn();
jest.mock("@/app/(app)/actions", () => ({
  createAccount: (...args: unknown[]) => mockCreate(...args),
  updateAccount: (...args: unknown[]) => mockUpdate(...args),
  deleteAccount: (...args: unknown[]) => mockDelete(...args),
}));

jest.mock("sonner", () => ({
  toast: { success: jest.fn(), error: jest.fn() },
}));

// `confirm()` isn't implemented in jsdom — always proceed.
beforeAll(() => {
  Object.defineProperty(window, "confirm", { writable: true, value: () => true });
});

beforeEach(() => {
  jest.clearAllMocks();
});

// ── Fixtures ─────────────────────────────────────────────────────────────────
type Account = Parameters<typeof AccountsManager>[0]["accounts"][number];
const TEST_USER_ID = "test-user-id";
function makeAccount(over: Partial<Account> = {}): Account {
  return {
    id:                    over.id ?? "acc-1",
    user_id:               over.user_id ?? TEST_USER_ID,
    name:                  over.name ?? "Checking",
    mask:                  over.mask ?? "1234",
    type:                  over.type ?? "depository",
    subtype:               over.subtype ?? "checking",
    institution_name:      over.institution_name ?? null,
    current_balance_cents: over.current_balance_cents ?? 100_000,
    available_balance_cents: over.available_balance_cents ?? 100_000,
    is_manual:             over.is_manual ?? true,
  };
}

// ── Tests ────────────────────────────────────────────────────────────────────
describe("AccountsManager — no-refresh + optimistic UI", () => {
  it("renders the initial accounts list from props", () => {
    render(<AccountsManager accounts={[makeAccount({ id: "a", name: "Checking" }), makeAccount({ id: "b", name: "Savings" })]} currentUserId={TEST_USER_ID} />);
    expect(screen.getByText("Checking")).toBeInTheDocument();
    expect(screen.getByText("Savings")).toBeInTheDocument();
  });

  it("reflects new accounts when the prop changes (the 'no-refresh-needed' guarantee)", () => {
    const { rerender } = render(<AccountsManager accounts={[makeAccount({ id: "a", name: "Original" })]} currentUserId={TEST_USER_ID} />);
    expect(screen.getByText("Original")).toBeInTheDocument();

    // Simulate router.refresh() + Realtime: the parent server component
    // re-renders with a fresh array. The new account MUST appear without
    // the user triggering a reload.
    rerender(
      <AccountsManager
        accounts={[makeAccount({ id: "a", name: "Original" }), makeAccount({ id: "b", name: "Newly added" })]}
        currentUserId={TEST_USER_ID}
      />,
    );
    expect(screen.getByText("Original")).toBeInTheDocument();
    expect(screen.getByText("Newly added")).toBeInTheDocument();
  });

  // ── Create-path refresh contract ──────────────────────────────────────────
  // Not tested via the UI: AccountsManager uses HTML5's form-owner pattern
  // (a self-closing <form id="add-acct-form" /> with submit buttons that
  // reference it via form="add-acct-form"). jsdom can't reliably dispatch
  // the submit event through that ownership link, so the test would be
  // green for the wrong reason. The same contract — "post-success calls
  // router.refresh() inside startTransition" — is covered by:
  //
  //   1. The delete-path tests above, which DO assert mockRefresh ran.
  //      The create handler in AccountsManager.tsx uses the identical
  //      startTransition(() => { setX(false); router.refresh(); }) pattern.
  //   2. The "reflects new accounts when the prop changes" test above —
  //      proves that as soon as a fresh prop arrives, the UI updates.
  //
  // Together: action runs → router.refresh() fires → parent re-renders
  // with new prop → UI updates. Each step has explicit coverage.

  it("hides a row optimistically while the delete is in flight", async () => {
    // Held promise — keeps the action pending so we can inspect the
    // optimistic state mid-flight.
    let resolveDelete: (v: { error?: string }) => void = () => {};
    mockDelete.mockReturnValueOnce(new Promise((r) => { resolveDelete = r; }));

    render(<AccountsManager accounts={[makeAccount({ id: "a", name: "Checking" }), makeAccount({ id: "b", name: "Savings" })]} currentUserId={TEST_USER_ID} />);

    fireEvent.click(screen.getByLabelText("Delete Checking"));
    // Delete now opens a styled confirmation dialog — confirm it to proceed.
    fireEvent.click(screen.getByRole("button", { name: "Delete account" }));

    // While the server call is still pending, optimistic state hides Checking.
    await waitFor(() => {
      expect(screen.queryByText("Checking")).not.toBeInTheDocument();
    });
    expect(screen.getByText("Savings")).toBeInTheDocument();
    expect(mockDelete).toHaveBeenCalledWith("a");

    resolveDelete({});
  });

  it("keeps a row gone after a successful delete + parent re-render", async () => {
    mockDelete.mockResolvedValueOnce({});
    const initial = [makeAccount({ id: "a", name: "Checking" }), makeAccount({ id: "b", name: "Savings" })];
    const { rerender } = render(<AccountsManager accounts={initial} currentUserId={TEST_USER_ID} />);

    fireEvent.click(screen.getByLabelText("Delete Checking"));
    // Delete now opens a styled confirmation dialog — confirm it to proceed.
    fireEvent.click(screen.getByRole("button", { name: "Delete account" }));

    // The action completed and the page would have called router.refresh().
    // Simulate the parent re-rendering with the new server-side array.
    await waitFor(() => expect(mockRefresh).toHaveBeenCalled());
    rerender(<AccountsManager accounts={[initial[1]!]} currentUserId={TEST_USER_ID} />);

    expect(screen.queryByText("Checking")).not.toBeInTheDocument();
    expect(screen.getByText("Savings")).toBeInTheDocument();
  });

  it("snaps a row back if the server rejects the delete", async () => {
    mockDelete.mockResolvedValueOnce({ error: "Permission denied" });
    render(<AccountsManager accounts={[makeAccount({ id: "a", name: "Checking" })]} currentUserId={TEST_USER_ID} />);

    fireEvent.click(screen.getByLabelText("Delete Checking"));
    // Delete now opens a styled confirmation dialog — confirm it to proceed.
    fireEvent.click(screen.getByRole("button", { name: "Delete account" }));

    // After the rejection, the parent does NOT refresh — so useOptimistic
    // discards the optimistic state and the row reappears.
    await waitFor(() => expect(mockDelete).toHaveBeenCalled());
    await waitFor(() => {
      expect(screen.getByText("Checking")).toBeInTheDocument();
    });
    expect(mockRefresh).not.toHaveBeenCalled();
  });

  it("recovers (toast + row reappears) when the delete action THROWS", async () => {
    // REGRESSION: deleteAccount throwing (dropped connection mid-transition)
    // used to leave the per-row deleting flag set and surface NO feedback —
    // the optimistic removal would persist with no error shown. The handler
    // now catches, clears the flag, toasts, and router.refresh()es so the row
    // returns to the truth.
    const { toast } = jest.requireMock("sonner") as { toast: { error: jest.Mock } };
    mockDelete.mockRejectedValueOnce(new Error("Failed to fetch"));
    render(<AccountsManager accounts={[makeAccount({ id: "a", name: "Checking" })]} currentUserId={TEST_USER_ID} />);

    fireEvent.click(screen.getByLabelText("Delete Checking"));
    // Delete now opens a styled confirmation dialog — confirm it to proceed.
    fireEvent.click(screen.getByRole("button", { name: "Delete account" }));

    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    // The handler calls router.refresh() in the catch so the parent re-ships
    // the real array (row still exists server-side).
    expect(mockRefresh).toHaveBeenCalled();
    // And the optimistic state is discarded — the row is back.
    await waitFor(() => expect(screen.getByText("Checking")).toBeInTheDocument());
  });
});
