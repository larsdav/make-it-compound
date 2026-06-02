/**
 * Tests for the interest page's interactive bits:
 *   - Inline1098Form  → posts to /api/tax-inputs
 *   - ManualAprForm   → POST (no debt) or PATCH (existing debt) to /api/debts
 *   - PayoffSlider    → renders + recomputes on slider change
 *
 * Focus: input validation + bounded payloads + correct endpoint routing.
 * Server-side validation lives in the route tests; here we lock down the
 * client surface that those endpoints have to trust.
 */

import React from "react";
import { render, screen, fireEvent, act } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import fetchMock from "jest-fetch-mock";

const pushMock = jest.fn();
const refreshMock = jest.fn();
jest.mock("next/navigation", () => ({
  useRouter: () => ({ push: pushMock, refresh: refreshMock }),
}));

const toastError = jest.fn();
const toastSuccess = jest.fn();
jest.mock("sonner", () => ({
  toast: { error: (m: string) => toastError(m), success: (m: string) => toastSuccess(m) },
}));

import { Inline1098Form, ManualAprForm, PayoffSlider } from "@/app/(app)/app/interest/InterestClient";

beforeEach(() => {
  fetchMock.resetMocks();
  pushMock.mockReset();
  refreshMock.mockReset();
  toastError.mockReset();
  toastSuccess.mockReset();
});

// ─── Inline1098Form ───────────────────────────────────────────────────────

describe("<Inline1098Form>", () => {
  const baseProps = {
    taxYear:           2026,
    mortgageEstCents:  812_300,
    studentEstCents:   213_700,
    mortgage1098Cents: null as number | null,
    student1098Cents:  null as number | null,
  };

  it("renders only an opener trigger initially (no input visible)", () => {
    render(<Inline1098Form {...baseProps} />);
    expect(screen.queryByLabelText(/mortgage interest/i)).not.toBeInTheDocument();
    expect(screen.getByText(/enter 1098 amounts here/i)).toBeInTheDocument();
  });

  it("switches the trigger label when amounts are already saved", () => {
    render(<Inline1098Form {...baseProps} mortgage1098Cents={500_000} />);
    expect(screen.getByText(/edit 1098 amounts here/i)).toBeInTheDocument();
  });

  it("posts merged payload to /api/tax-inputs and refreshes router", async () => {
    fetchMock.mockResponseOnce(JSON.stringify({ ok: true }));
    render(<Inline1098Form {...baseProps} />);
    await userEvent.click(screen.getByText(/enter 1098 amounts here/i));
    const mort = screen.getByLabelText(/1098 box 1 mortgage/i);
    await userEvent.clear(mort);
    await userEvent.type(mort, "8123.00");
    await userEvent.click(screen.getByText("Save"));

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/tax-inputs",
      expect.objectContaining({ method: "PUT" }),
    );
    const body = JSON.parse(fetchMock.mock.calls[0]![1]!.body as string);
    expect(body).toMatchObject({ taxYear: 2026, mortgageInterest1098Cents: "8123.00" });
    expect(refreshMock).toHaveBeenCalled();
  });

  it("only renders the mortgage row when student est is zero", () => {
    render(<Inline1098Form {...baseProps} studentEstCents={0} />);
    fireEvent.click(screen.getByText(/enter 1098 amounts here/i));
    expect(screen.getByLabelText(/mortgage interest/i)).toBeInTheDocument();
    expect(screen.queryByLabelText(/student loan/i)).not.toBeInTheDocument();
  });

  it("shows an error toast when the API rejects the request", async () => {
    fetchMock.mockResponseOnce("", { status: 400 });
    render(<Inline1098Form {...baseProps} />);
    await userEvent.click(screen.getByText(/enter 1098 amounts here/i));
    await userEvent.click(screen.getByText("Save"));
    expect(toastError).toHaveBeenCalled();
    expect(refreshMock).not.toHaveBeenCalled();
  });

  it("caps mortgage input length via maxLength=12 to prevent absurd payloads", () => {
    render(<Inline1098Form {...baseProps} />);
    fireEvent.click(screen.getByText(/enter 1098 amounts here/i));
    const input = screen.getByLabelText(/mortgage interest/i) as HTMLInputElement;
    expect(input.maxLength).toBe(12);
    // mobile-friendly numeric keypad
    expect(input.inputMode).toBe("decimal");
  });
});

// ─── ManualAprForm ────────────────────────────────────────────────────────

describe("<ManualAprForm>", () => {
  const baseProps = {
    accountId:    "11111111-1111-4111-8111-111111111111",
    accountName:  "Chase Sapphire",
    balanceCents: 250_000,
    debtId:       null as string | null,
    debtType:     "credit_card",
  };

  it("renders Set APR opener, hides input until clicked", () => {
    render(<ManualAprForm {...baseProps} />);
    expect(screen.queryByLabelText(/APR for/i)).not.toBeInTheDocument();
    expect(screen.getByText("Set APR")).toBeInTheDocument();
  });

  it("rejects APR > 100 with a client-side toast (no fetch fired)", async () => {
    render(<ManualAprForm {...baseProps} />);
    await userEvent.click(screen.getByText("Set APR"));
    await userEvent.type(screen.getByLabelText(/APR for/i), "150");
    await userEvent.click(screen.getByText("Save"));
    expect(toastError).toHaveBeenCalledWith(expect.stringMatching(/between 0 and 100/));
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects negative APR", async () => {
    render(<ManualAprForm {...baseProps} />);
    await userEvent.click(screen.getByText("Set APR"));
    await userEvent.type(screen.getByLabelText(/APR for/i), "-5");
    await userEvent.click(screen.getByText("Save"));
    expect(toastError).toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects non-numeric input", async () => {
    render(<ManualAprForm {...baseProps} />);
    await userEvent.click(screen.getByText("Set APR"));
    await userEvent.type(screen.getByLabelText(/APR for/i), "abc");
    await userEvent.click(screen.getByText("Save"));
    expect(toastError).toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("strips a stray '%' from input and saves the numeric part", async () => {
    fetchMock.mockResponseOnce(JSON.stringify({ id: "new" }), { status: 201 });
    render(<ManualAprForm {...baseProps} />);
    await userEvent.click(screen.getByText("Set APR"));
    await userEvent.type(screen.getByLabelText(/APR for/i), "22%");
    await userEvent.click(screen.getByText("Save"));
    expect(fetchMock).toHaveBeenCalled();
    const body = JSON.parse(fetchMock.mock.calls[0]![1]!.body as string);
    expect(body.aprBasisPoints).toBe(2200);
  });

  it("POSTs a new debt when no debtId is provided", async () => {
    fetchMock.mockResponseOnce(JSON.stringify({ id: "new" }), { status: 201 });
    render(<ManualAprForm {...baseProps} />);
    await userEvent.click(screen.getByText("Set APR"));
    await userEvent.type(screen.getByLabelText(/APR for/i), "19.99");
    await userEvent.click(screen.getByText("Save"));

    expect(fetchMock).toHaveBeenCalledWith("/api/debts", expect.objectContaining({ method: "POST" }));
    const body = JSON.parse(fetchMock.mock.calls[0]![1]!.body as string);
    expect(body).toMatchObject({
      name:                 "Chase Sapphire",
      type:                 "credit_card",
      balanceCents:         250_000,
      originalBalanceCents: 250_000,
      aprBasisPoints:       1999,
      minPaymentCents:      0,
      payoffStrategy:       "avalanche",
      accountId:            "11111111-1111-4111-8111-111111111111",
    });
    expect(refreshMock).toHaveBeenCalled();
  });

  it("PATCHes the existing debt when debtId is provided", async () => {
    fetchMock.mockResponseOnce(JSON.stringify({ ok: true }));
    render(<ManualAprForm {...baseProps} debtId="22222222-2222-4222-8222-222222222222" />);
    await userEvent.click(screen.getByText("Set APR"));
    await userEvent.type(screen.getByLabelText(/APR for/i), "8");
    await userEvent.click(screen.getByText("Save"));

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/debts/22222222-2222-4222-8222-222222222222",
      expect.objectContaining({ method: "PATCH" }),
    );
    const body = JSON.parse(fetchMock.mock.calls[0]![1]!.body as string);
    // PATCH only sends APR — does not let the client overwrite name/balance.
    expect(Object.keys(body)).toEqual(["aprBasisPoints"]);
    expect(body.aprBasisPoints).toBe(800);
  });

  it("normalises a negative-stored credit-card balance to positive cents", async () => {
    fetchMock.mockResponseOnce(JSON.stringify({ id: "new" }), { status: 201 });
    render(<ManualAprForm {...baseProps} balanceCents={-250_000} />);
    await userEvent.click(screen.getByText("Set APR"));
    await userEvent.type(screen.getByLabelText(/APR for/i), "20");
    await userEvent.click(screen.getByText("Save"));
    const body = JSON.parse(fetchMock.mock.calls[0]![1]!.body as string);
    expect(body.balanceCents).toBe(250_000);
    expect(body.originalBalanceCents).toBe(250_000);
  });

  it("caps input via maxLength=6 so a paste of 100k+ chars can't be sent", async () => {
    render(<ManualAprForm {...baseProps} />);
    await userEvent.click(screen.getByText("Set APR"));
    const input = screen.getByLabelText(/APR for/i) as HTMLInputElement;
    expect(input.maxLength).toBe(6);
    expect(input.inputMode).toBe("decimal");
  });
});

// ─── PayoffSlider ─────────────────────────────────────────────────────────

describe("<PayoffSlider>", () => {
  const baseProps = {
    balanceCents:         500_000,
    aprBps:               2200,
    baselineMonthlyCents: 15_000,
  };

  it("renders with $0 extra by default and no result line", () => {
    render(<PayoffSlider {...baseProps} />);
    // Default extra = 0: the editable amount input reads "0" and no payoff
    // result card ("Paid off in") is shown.
    const amountInput = screen.getByLabelText(/extra monthly payment in dollars/i) as HTMLInputElement;
    expect(amountInput.value).toBe("0");
    expect(screen.queryByText(/paid off in/i)).not.toBeInTheDocument();
  });

  it("displays the payoff result when extra > 0", () => {
    render(<PayoffSlider {...baseProps} />);
    const slider = screen.getByRole("slider");
    act(() => { fireEvent.change(slider, { target: { value: "100" } }); });
    const amountInput = screen.getByLabelText(/extra monthly payment in dollars/i) as HTMLInputElement;
    expect(amountInput.value).toBe("100");
    expect(screen.getByText(/paid off in/i)).toBeInTheDocument();
  });

  it("renders the baseline payment in the label", () => {
    render(<PayoffSlider {...baseProps} baselineMonthlyCents={20_000} />);
    expect(screen.getByText(/baseline \$200\/mo/)).toBeInTheDocument();
  });

  it("falls back to a friendly message when baseline can't cover interest", () => {
    // $5k balance at 24% APR → $100/mo just to cover interest. Baseline
    // of $50 means it never pays off.
    render(<PayoffSlider balanceCents={500_000} aprBps={2400} baselineMonthlyCents={5_000} />);
    const slider = screen.getByRole("slider");
    act(() => { fireEvent.change(slider, { target: { value: "25" } }); });
    expect(screen.getByText(/doesn't cover interest/i)).toBeInTheDocument();
  });

  it("slider max scales with balance (capped at 2000, $50 steps above 500)", () => {
    // balance $5,000 → Math.round(500000/200/25)*25 = 2500, clamped to 2000.
    render(<PayoffSlider {...baseProps} />);
    const slider = screen.getByRole("slider") as HTMLInputElement;
    expect(slider.min).toBe("0");
    expect(slider.max).toBe("2000");
    expect(slider.step).toBe("50");
  });

  it("slider floors at 0–500 in $25 steps for a small balance", () => {
    // balance $300 → Math.round(30000/200/25)*25 = 150, floored to 500 → $25 step.
    render(<PayoffSlider {...baseProps} balanceCents={30_000} />);
    const slider = screen.getByRole("slider") as HTMLInputElement;
    expect(slider.min).toBe("0");
    expect(slider.max).toBe("500");
    expect(slider.step).toBe("25");
  });
});
