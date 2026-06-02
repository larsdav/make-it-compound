/**
 * Tests for sync-time interest/transfer detection. Pure function — no env
 * mocks required.
 */

import {
  detectSystemCategory,
  buildAccountTypeLookup,
  type DetectInput,
} from "@/lib/categories/detect";

const sys = {
  ccPaymentId:       "ccpay-id",
  accountTransferId: "acct-xfer-id",
  interestId:        "interest-id",
  rewardId:          "reward-id",
};

function input(partial: Partial<DetectInput>): DetectInput {
  return {
    plaid_transaction_id: "tx-1",
    account_id:           "acct-1",
    merchant_name:        "",
    raw_name:             "",
    plaid_pfc_primary:    null,
    ...partial,
  };
}

describe("detectSystemCategory — interest", () => {
  it("flags INTEREST CHARGE on credit accounts as interest", () => {
    const r = detectSystemCategory(input({ merchant_name: "INTEREST CHARGE PURCHASES" }), "credit", sys);
    expect(r).toBe(sys.interestId);
  });

  it("flags 'finance charge' on loan accounts as interest", () => {
    const r = detectSystemCategory(input({ raw_name: "FINANCE CHARGE - VARIABLE" }), "loan", sys);
    expect(r).toBe(sys.interestId);
  });

  it("flags 'INT CHG' abbreviation as interest", () => {
    const r = detectSystemCategory(input({ merchant_name: "INT CHG ON CASH ADV" }), "credit", sys);
    expect(r).toBe(sys.interestId);
  });

  it("does NOT flag interest-shaped text on depository accounts (false-positive guard)", () => {
    const r = detectSystemCategory(input({ merchant_name: "INTEREST CHARGE" }), "depository", sys);
    expect(r).toBeNull();
  });

  it("does NOT flag arbitrary merchants on credit accounts", () => {
    const r = detectSystemCategory(input({ merchant_name: "STARBUCKS", raw_name: "STARBUCKS #4521" }), "credit", sys);
    expect(r).toBeNull();
  });

  it("is case-insensitive", () => {
    const r = detectSystemCategory(input({ merchant_name: "interest charge" }), "credit", sys);
    expect(r).toBe(sys.interestId);
  });
});

describe("detectSystemCategory — transfers", () => {
  it("flags Plaid TRANSFER_OUT as account transfer", () => {
    const r = detectSystemCategory(input({ plaid_pfc_primary: "TRANSFER_OUT" }), "depository", sys);
    expect(r).toBe(sys.accountTransferId);
  });

  it("flags Plaid TRANSFER_IN as account transfer", () => {
    const r = detectSystemCategory(input({ plaid_pfc_primary: "TRANSFER_IN" }), "depository", sys);
    expect(r).toBe(sys.accountTransferId);
  });

  it("flags Plaid LOAN_PAYMENTS as credit-card / loan payment (kept separate from account transfers)", () => {
    const r = detectSystemCategory(input({ plaid_pfc_primary: "LOAN_PAYMENTS" }), "depository", sys);
    expect(r).toBe(sys.ccPaymentId);
  });

  it("does NOT flag random PFC primary values", () => {
    const r = detectSystemCategory(input({ plaid_pfc_primary: "FOOD_AND_DRINK" }), "depository", sys);
    expect(r).toBeNull();
  });
});

describe("detectSystemCategory — precedence", () => {
  it("interest match wins over a transfer-flavoured PFC primary on a credit account", () => {
    const r = detectSystemCategory(
      input({ merchant_name: "INTEREST CHARGE", plaid_pfc_primary: "TRANSFER_OUT" }),
      "credit",
      sys,
    );
    expect(r).toBe(sys.interestId);
  });
});

describe("buildAccountTypeLookup", () => {
  it("returns the account type for a known Plaid account id", () => {
    const lookup = buildAccountTypeLookup([
      { plaid_account_id: "acct-a", type: "credit" },
      { plaid_account_id: "acct-b", type: "depository" },
    ]);
    expect(lookup.get("acct-a")).toBe("credit");
    expect(lookup.get("acct-b")).toBe("depository");
  });

  it("returns null for unknown ids", () => {
    const lookup = buildAccountTypeLookup([{ plaid_account_id: "acct-a", type: "credit" }]);
    expect(lookup.get("missing")).toBeNull();
  });

  it("skips rows with null plaid_account_id", () => {
    const lookup = buildAccountTypeLookup([{ plaid_account_id: null, type: "credit" }]);
    expect(lookup.get("anything")).toBeNull();
  });
});
