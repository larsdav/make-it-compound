/**
 * Household-aware ledger read in applyMappingRules (the 2026-06-28 change).
 *
 * The flagged trap: budget-method learned RULES live under the budget OWNER,
 * but when a household PARTNER's own-account transactions are mapped into the
 * owner's buckets, the ledger lookup for those transactions must read under the
 * PARTNER's user_id — reading under the owner would find nothing and the rule
 * would never apply. This pins: rules table read under owner, ledger read under
 * the transaction owner.
 */

import { createMockEnv, type MockD1 } from "../../../__mocks__/cfEnvMock";
import { applyMappingRules } from "@/lib/budget-methods/mapping-rules";
import { applyCategoryLinks } from "@/lib/budget-methods/category-links";

describe("applyMappingRules — owner !== transaction owner", () => {
  it("reads rules under the OWNER but the ledger under the transaction owner", async () => {
    const env = createMockEnv();
    const core = env.DB_CORE as unknown as MockD1;
    const ledger = env.DB_LEDGER as unknown as MockD1;

    // Rules table (DB_CORE): an owner rule matching merchant "NETFLIX".
    core._stmt.all.mockResolvedValue({
      results: [{
        id: "r1", pattern: "NETFLIX", pattern_normalized: "NETFLIX", amount_cents: null,
        entity_id: null, counterparty_entity_id: null, target_id: "cat-streaming",
      }],
      meta: {}, success: true,
    });
    // Ledger (DB_LEDGER): the PARTNER's transaction key fields.
    ledger._stmt.all.mockResolvedValue({
      results: [{
        id: "txn1", merchant: "NETFLIX.COM", amount_cents: 1599,
        merchant_entity_id: null, counterparty_entity_id: null,
      }],
      meta: {}, success: true,
    });

    const matches = await applyMappingRules(
      env as never,
      "OWNER",
      "zero_based",
      [{ id: "txn1", merchant: "NETFLIX.COM", amountCents: 1599 }],
      new Set(["cat-streaming"]),
      "PARTNER", // txnOwnerId
    );

    expect(matches).toEqual([{ transactionId: "txn1", targetId: "cat-streaming" }]);

    // Rules read keyed on the OWNER (shared household learning).
    const ruleBinds = core._stmt.bind.mock.calls.flat();
    expect(ruleBinds).toContain("OWNER");
    expect(ruleBinds).not.toContain("PARTNER");

    // Ledger read keyed on the transaction owner (PARTNER) — the flagged trap.
    const ledgerBinds = ledger._stmt.bind.mock.calls.flat();
    expect(ledgerBinds).toContain("PARTNER");
    expect(ledgerBinds).not.toContain("OWNER");
  });

  it("defaults the ledger read to the owner when no txnOwnerId is given (solo)", async () => {
    const env = createMockEnv();
    const core = env.DB_CORE as unknown as MockD1;
    const ledger = env.DB_LEDGER as unknown as MockD1;
    core._stmt.all.mockResolvedValue({
      results: [{
        id: "r1", pattern: "NETFLIX", pattern_normalized: "NETFLIX", amount_cents: null,
        entity_id: null, counterparty_entity_id: null, target_id: "cat-streaming",
      }],
      meta: {}, success: true,
    });
    ledger._stmt.all.mockResolvedValue({
      results: [{ id: "t", merchant: "NETFLIX", amount_cents: 1599, merchant_entity_id: null, counterparty_entity_id: null }],
      meta: {}, success: true,
    });

    await applyMappingRules(
      env as never, "SOLO", "zero_based",
      [{ id: "t", merchant: "NETFLIX", amountCents: 1599 }],
      new Set(["cat-streaming"]),
      // no txnOwnerId → defaults to the owner
    );
    const ledgerBinds = ledger._stmt.bind.mock.calls.flat();
    expect(ledgerBinds).toContain("SOLO");
  });
});

describe("applyCategoryLinks — owner !== transaction owner", () => {
  it("reads links under the OWNER but the ledger (category lookup) under the transaction owner", async () => {
    const env = createMockEnv();
    const core = env.DB_CORE as unknown as MockD1;
    const ledger = env.DB_LEDGER as unknown as MockD1;

    // method_category_links (DB_CORE): owner links the "dining" ledger category
    // to envelope e1.
    core._stmt.all.mockResolvedValue({
      results: [{ category_id: "cat-dining", target_id: "e1" }],
      meta: {}, success: true,
    });
    // Ledger (DB_LEDGER): the PARTNER's unmapped txn carries category "dining".
    ledger._stmt.all.mockResolvedValue({
      results: [{ id: "txn1", category_id: "cat-dining" }],
      meta: {}, success: true,
    });

    const matches = await applyCategoryLinks(
      env as never, "OWNER", "envelope", [{ id: "txn1" }], new Set(["e1"]), "PARTNER",
    );
    expect(matches).toEqual([{ transactionId: "txn1", targetId: "e1" }]);

    const linkBinds = core._stmt.bind.mock.calls.flat();
    expect(linkBinds).toContain("OWNER");
    expect(linkBinds).not.toContain("PARTNER");

    const ledgerBinds = ledger._stmt.bind.mock.calls.flat();
    expect(ledgerBinds).toContain("PARTNER");
    expect(ledgerBinds).not.toContain("OWNER");
  });
});
