/**
 * Household attribution chip on the transactions row.
 *
 * Guards the turn-1 + turn-2 changes:
 *   - a sibling member's row shows the `owner` chip (name + initials fallback)
 *   - editing is NOT locked on that row (the read-only gating was removed when
 *     metadata became household-editable) — the notes input stays enabled
 */
import React from "react";
import { render, screen, fireEvent } from "@testing-library/react";
import TransactionRow, { ownerInitials } from "@/app/(app)/app/transactions/TransactionRow";

jest.mock("next/navigation", () => ({
  useRouter: () => ({ push: jest.fn(), refresh: jest.fn() }),
}));

jest.mock("sonner", () => ({ toast: { success: jest.fn(), error: jest.fn() } }));

// The row imports the action barrel; stub the ones it can call so importing a
// "use server" module doesn't drag real server code into jsdom.
jest.mock("@/app/(app)/actions", () => ({
  updateTransactionCategory:     jest.fn().mockResolvedValue({}),
  updateTransactionNote:         jest.fn().mockResolvedValue({}),
  setTransactionExcludedFromRate: jest.fn().mockResolvedValue({}),
  splitTransaction:              jest.fn().mockResolvedValue({}),
  unsplitTransaction:            jest.fn().mockResolvedValue({}),
  confirmAiCategoryAsRule:       jest.fn().mockResolvedValue({ ok: true }),
}));

const txn = {
  id: "t1",
  name: "Starbucks",
  merchant_name: "Starbucks",
  amount_cents: 500,
  pending: false,
  notes: null,
  categories: null,
  accounts: { name: "Checking", mask: "1234" },
  category_id: null,
  ai_confidence: null as null,
  excluded_from_rate: false,
};

describe("ownerInitials (web)", () => {
  it("first + last word, single-word, and empty fallback", () => {
    expect(ownerInitials("Bob Partner")).toBe("BP");
    expect(ownerInitials("Ada B. Lovelace")).toBe("AL");
    expect(ownerInitials("Bob")).toBe("BO");
    expect(ownerInitials("   ")).toBe("?");
  });
});

describe("TransactionRow — household owner chip", () => {
  it("renders the attribution chip (name + initials) for a sibling's row", () => {
    render(<TransactionRow transaction={txn} allCategories={[]} owner={{ name: "Bob Partner", avatarUrl: null }} />);
    expect(screen.getByText("Bob Partner")).toBeInTheDocument();
    expect(screen.getByText("BP")).toBeInTheDocument(); // initials fallback (no avatarUrl)
  });

  it("does NOT lock editing on a sibling's row (notes input stays enabled)", () => {
    render(<TransactionRow transaction={txn} allCategories={[]} owner={{ name: "Bob Partner", avatarUrl: null }} />);
    // Expand the row to reveal the inline editors.
    fireEvent.click(screen.getByText("Starbucks"));
    const note = screen.getByPlaceholderText("Add a note…");
    expect(note).not.toBeDisabled();
  });
});
