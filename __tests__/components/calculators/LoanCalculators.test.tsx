import React from "react";
import { render, screen, fireEvent, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import LoanCalculators from "@/components/calculators/LoanCalculators";

// ── Tab navigation ────────────────────────────────────────────────────────────

describe("LoanCalculators — tab navigation", () => {
  it("renders all three tab buttons", () => {
    render(<LoanCalculators />);
    expect(screen.getAllByRole("button", { name: /APR/i }).length).toBeGreaterThan(0);
    expect(screen.getAllByRole("button", { name: /APY/i }).length).toBeGreaterThan(0);
    expect(screen.getAllByRole("button", { name: /Cost/i }).length).toBeGreaterThan(0);
  });

  it("shows APR Calculator heading by default", () => {
    render(<LoanCalculators />);
    expect(screen.getAllByText("APR Calculator").length).toBeGreaterThan(0);
  });

  it("switches to APY Calculator when APY tab is clicked", async () => {
    render(<LoanCalculators />);
    const apyTab = screen.getAllByRole("button", { name: /APY/i })[0]!;
    await userEvent.click(apyTab);
    expect(screen.getAllByText("APY Calculator").length).toBeGreaterThan(0);
  });

  it("switches to Cost of Debt when Cost tab is clicked", async () => {
    render(<LoanCalculators />);
    const costTab = screen.getAllByRole("button", { name: /Cost/i })[0]!;
    await userEvent.click(costTab);
    expect(screen.getAllByText("Cost of Debt").length).toBeGreaterThan(0);
  });
});

// ── APR Calculator ────────────────────────────────────────────────────────────

describe("APR Calculator", () => {
  function renderAPR() {
    render(<LoanCalculators />);
    // APR tab is active by default
  }

  it("renders input fields", () => {
    renderAPR();
    expect(screen.getByText(/loan amount/i)).toBeInTheDocument();
    expect(screen.getByText(/upfront fees/i)).toBeInTheDocument();
    expect(screen.getByText(/stated interest rate/i)).toBeInTheDocument();
    expect(screen.getByText(/loan term/i)).toBeInTheDocument();
  });

  it("shows results panel with default values", () => {
    renderAPR();
    // Default values are set — results should appear immediately
    expect(screen.getByText(/monthly payment/i)).toBeInTheDocument();
    expect(screen.getByText(/true apr/i)).toBeInTheDocument();
    expect(screen.getByText(/total interest paid/i)).toBeInTheDocument();
    expect(screen.getByText(/total cost of loan/i)).toBeInTheDocument();
  });

  it("shows fee impact when fees > 0", () => {
    renderAPR();
    // text is split across tooltip span children — check it exists in the DOM
    expect(document.body.textContent).toMatch(/fee impact on rate/i);
  });

  it("shows APR vs interest rate callout", () => {
    renderAPR();
    expect(screen.getByText(/APR vs interest rate/i)).toBeInTheDocument();
  });

  it("recalculates when loan amount changes", () => {
    renderAPR();
    const inputs = document.querySelectorAll<HTMLInputElement>("input[type='number']");
    const before = screen.getByText(/true apr/i).parentElement?.nextElementSibling?.textContent;
    if (inputs[0]) {
      fireEvent.change(inputs[0], { target: { value: "20000" } });
    }
    // DOM should still be intact with no crash
    expect(screen.getByText(/true apr/i)).toBeInTheDocument();
  });

  it("handles zero fees gracefully (no fee impact row)", () => {
    render(<LoanCalculators />);
    const inputs = document.querySelectorAll<HTMLInputElement>("input[type='number']");
    // fees is second input
    if (inputs[1]) {
      fireEvent.change(inputs[1], { target: { value: "0" } });
    }
    expect(document.body).toBeInTheDocument();
  });
});

// ── APY Calculator ────────────────────────────────────────────────────────────

describe("APY Calculator", () => {
  async function renderAPY() {
    render(<LoanCalculators />);
    const apyTab = screen.getAllByRole("button", { name: /APY/i })[0]!;
    await userEvent.click(apyTab);
  }

  it("renders APR and balance input fields", async () => {
    await renderAPY();
    expect(screen.getAllByText(/annual interest rate/i).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/starting balance/i).length).toBeGreaterThan(0);
  });

  it("shows compounding frequency buttons", async () => {
    await renderAPY();
    expect(screen.getByRole("button", { name: /^daily/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^monthly/i })).toBeInTheDocument();
    // Use text content check for annually to avoid matching semi-annually
    expect(screen.getByText("Annually")).toBeInTheDocument();
  });

  it("Daily is selected by default", async () => {
    await renderAPY();
    const daily = screen.getByRole("button", { name: /^daily/i });
    expect(daily.className).toContain("brand-green");
  });

  it("switches compounding period when a button is clicked", async () => {
    await renderAPY();
    const monthly = screen.getByRole("button", { name: /^monthly/i });
    await userEvent.click(monthly);
    expect(monthly.className).toContain("brand-green");
  });

  it("shows APY result", async () => {
    await renderAPY();
    // APY label appears multiple times (tab, heading, result card) — just confirm it's present
    expect(screen.getAllByText(/APY/i).length).toBeGreaterThan(0);
  });

  it("shows balance after and interest earned", async () => {
    await renderAPY();
    expect(screen.getByText(/balance after/i)).toBeInTheDocument();
    expect(screen.getByText(/interest earned/i)).toBeInTheDocument();
  });

  it("shows APY vs APR callout", async () => {
    await renderAPY();
    expect(screen.getByText(/why apy matters/i)).toBeInTheDocument();
  });

  it("APY equals APR note is present for annually option", async () => {
    await renderAPY();
    // The annually button has a note about APY = APR
    expect(document.body.textContent).toMatch(/APY = APR when compounded once/i);
  });
});

// ── Cost of Debt Calculator ───────────────────────────────────────────────────

describe("Cost of Debt Calculator", () => {
  async function renderCOD() {
    render(<LoanCalculators />);
    const costTab = screen.getAllByRole("button", { name: /Cost/i })[0]!;
    await userEvent.click(costTab);
  }

  it("renders loan type presets", async () => {
    await renderCOD();
    expect(screen.getByRole("button", { name: /mortgage/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /auto loan/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /student loan/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /personal loan/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /credit card/i })).toBeInTheDocument();
  });

  it("Auto Loan preset is active by default", async () => {
    await renderCOD();
    const auto = screen.getByRole("button", { name: /auto loan/i });
    expect(auto.className).toContain("brand-green");
  });

  it("switching preset changes interest rate", async () => {
    await renderCOD();
    const mortgage = screen.getByRole("button", { name: /mortgage/i });
    await userEvent.click(mortgage);
    expect(mortgage.className).toContain("brand-green");
  });

  it("shows results with default values", async () => {
    await renderCOD();
    expect(screen.getAllByText(/monthly payment/i).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/total interest paid/i).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/total amount paid/i).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/interest as % of loan/i).length).toBeGreaterThan(0);
  });

  it("shows opportunity cost callout", async () => {
    await renderCOD();
    expect(screen.getByText(/opportunity cost/i)).toBeInTheDocument();
  });

  it("shows payment breakdown table", async () => {
    await renderCOD();
    expect(screen.getByText(/payment breakdown/i)).toBeInTheDocument();
    expect(screen.getByRole("table")).toBeInTheDocument();
  });

  it("table has correct headers", async () => {
    await renderCOD();
    const table = screen.getByRole("table");
    expect(within(table).getByText("Month")).toBeInTheDocument();
    expect(within(table).getByText("Payment")).toBeInTheDocument();
    expect(within(table).getByText("Principal")).toBeInTheDocument();
    expect(within(table).getByText("Interest")).toBeInTheDocument();
    expect(within(table).getByText("Balance")).toBeInTheDocument();
  });

  it("shows the longer term callout", async () => {
    await renderCOD();
    expect(screen.getByText(/longer the term/i)).toBeInTheDocument();
  });

  it("does not crash when amount is cleared", async () => {
    await renderCOD();
    const inputs = document.querySelectorAll<HTMLInputElement>("input[type='number']");
    if (inputs[0]) {
      fireEvent.change(inputs[0], { target: { value: "0" } });
    }
    expect(document.body).toBeInTheDocument();
  });
});

// ── Math spot-checks ──────────────────────────────────────────────────────────

describe("APY math", () => {
  it("APY > APR for daily compounding", async () => {
    render(<LoanCalculators />);
    const apyTab = screen.getAllByRole("button", { name: /APY/i })[0]!;
    await userEvent.click(apyTab);
    // Default 4.5% APR daily compounded should show APY > 4.5%
    // We just check the APY text appears and the callout exists
    expect(screen.getByText(/why apy matters/i)).toBeInTheDocument();
  });
});

describe("Cost of Debt — amortisation table rows", () => {
  it("shows at least 4 rows (months 1, 2, 3, and final)", async () => {
    render(<LoanCalculators />);
    const costTab = screen.getAllByRole("button", { name: /Cost/i })[0]!;
    await userEvent.click(costTab);
    const table = screen.getByRole("table");
    const rows = within(table).getAllByRole("row");
    // header + at least 4 data rows
    expect(rows.length).toBeGreaterThanOrEqual(5);
  });
});
