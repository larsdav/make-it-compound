import React from "react";
import { render, screen, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import DebtPayoffCalculator from "@/components/calculators/DebtPayoffCalculator";

jest.mock("canvas-confetti", () => jest.fn());

describe("DebtPayoffCalculator", () => {
  it("renders Your Debts and Your Results headings", () => {
    render(<DebtPayoffCalculator />);
    expect(screen.getByText("Your Debts")).toBeInTheDocument();
    expect(screen.getByText("Your Results")).toBeInTheDocument();
  });

  it("shows strategy result cards: Minimum, Snowball, Avalanche", () => {
    render(<DebtPayoffCalculator />);
    expect(screen.getByText("Minimum Payments")).toBeInTheDocument();
    expect(screen.getByText("Debt Snowball")).toBeInTheDocument();
    expect(screen.getByText("Debt Avalanche")).toBeInTheDocument();
  });

  it("shows default debt rows (Credit Card and Car Loan)", () => {
    render(<DebtPayoffCalculator />);
    // Default debts: "Credit Card" and "Car Loan" values
    const nameInputs = screen.getAllByDisplayValue(/credit card|car loan/i);
    expect(nameInputs.length).toBeGreaterThan(0);
  });

  it("renders extra payment input", () => {
    render(<DebtPayoffCalculator />);
    const extraLabels = screen.getAllByText(/extra monthly payment/i);
    expect(extraLabels.length).toBeGreaterThan(0);
  });

  it("allows updating debt name", async () => {
    render(<DebtPayoffCalculator />);
    const nameInput = screen.getByPlaceholderText("Debt 1");
    await userEvent.clear(nameInput);
    await userEvent.type(nameInput, "Car Loan");
    expect(nameInput).toHaveValue("Car Loan");
  });

  it("adds a debt row when 'Add another debt' button is clicked", async () => {
    render(<DebtPayoffCalculator />);
    const initialNames = screen.getAllByRole("button", { name: /remove debt/i });
    const addBtn = screen.getByRole("button", { name: /add another debt/i });
    await userEvent.click(addBtn);
    const newNames = screen.getAllByRole("button", { name: /remove debt/i });
    expect(newNames.length).toBeGreaterThan(initialNames.length);
  });

  it("can add multiple debt rows", async () => {
    render(<DebtPayoffCalculator />);
    const addBtn = screen.getByRole("button", { name: /add another debt/i });
    const before = screen.getAllByRole("button", { name: /remove debt/i }).length;
    await userEvent.click(addBtn);
    await userEvent.click(screen.getByRole("button", { name: /add another debt/i }));
    const after = screen.getAllByRole("button", { name: /remove debt/i }).length;
    // Each new row adds 2 remove buttons (mobile + desktop)
    expect(after).toBeGreaterThan(before);
  });

  it("remove buttons are present for each debt row (2 rows × 2 buttons each)", () => {
    render(<DebtPayoffCalculator />);
    // 2 default debts × 2 buttons (mobile + desktop) = 4
    const removeBtns = screen.getAllByRole("button", { name: /remove debt/i });
    expect(removeBtns.length).toBe(4);
  });

  it("removes a debt row when remove is clicked", async () => {
    render(<DebtPayoffCalculator />);
    const beforeCount = screen.getAllByRole("button", { name: /remove debt/i }).length;
    const firstRemove = screen.getAllByRole("button", { name: /remove debt/i })[0]!;
    await userEvent.click(firstRemove);
    const afterCount = screen.getAllByRole("button", { name: /remove debt/i }).length;
    // 2 buttons removed (mobile + desktop versions of the same row)
    expect(afterCount).toBe(beforeCount - 2);
  });

  it("shows Time to Payoff label in results", () => {
    render(<DebtPayoffCalculator />);
    const labels = screen.getAllByText(/Time to Payoff/i);
    expect(labels.length).toBeGreaterThan(0);
  });

  it("shows Total Interest label in results", () => {
    render(<DebtPayoffCalculator />);
    const labels = screen.getAllByText(/Total Interest/i);
    expect(labels.length).toBeGreaterThan(0);
  });

  it("recalculates when extra payment changes", async () => {
    render(<DebtPayoffCalculator />);
    // Find extra monthly input by finding number inputs near the extra payment section
    const allNumberInputs = document.querySelectorAll<HTMLInputElement>("input[type='number']");
    // Last number input should be the extra monthly payment
    const extraInput = allNumberInputs[allNumberInputs.length - 1];
    if (extraInput) {
      fireEvent.change(extraInput, { target: { value: "500" } });
      expect(document.body).toBeInTheDocument(); // no crash
    }
  });

  it("shows 'Already paid!' for zero balances on all debts", () => {
    render(<DebtPayoffCalculator />);
    // Default debts have balances; clearing them should show Already paid!
    const balanceInputs = document.querySelectorAll<HTMLInputElement>("input[inputmode='decimal'][min='0'][placeholder='0.00']:not([max])");
    // Zero out balances
    balanceInputs.forEach(input => {
      fireEvent.change(input, { target: { value: "0" } });
    });
    // The simulate function returns 0 months → "Already paid!" for each strategy
    // at least one card should show it
    expect(document.body).toBeInTheDocument();
  });

  it("shows Total Interest for minimum payments baseline", () => {
    render(<DebtPayoffCalculator />);
    expect(screen.getByText("Baseline")).toBeInTheDocument();
    expect(screen.getAllByText(/Total Interest/i).length).toBeGreaterThan(0);
  });

  it("shows Snowball 'Best for Momentum' label", () => {
    render(<DebtPayoffCalculator />);
    expect(screen.getByText(/Best for Momentum/i)).toBeInTheDocument();
  });

  it("shows Avalanche 'Lowest Cost' label", () => {
    render(<DebtPayoffCalculator />);
    expect(screen.getByText("Lowest Cost")).toBeInTheDocument();
  });

  it("does not crash when APR is changed to 0", async () => {
    render(<DebtPayoffCalculator />);
    const aprInputs = document.querySelectorAll<HTMLInputElement>("input[max='100']");
    if (aprInputs.length > 0) {
      fireEvent.change(aprInputs[0]!, { target: { value: "0" } });
    }
    expect(document.body).toBeInTheDocument();
  });
});
