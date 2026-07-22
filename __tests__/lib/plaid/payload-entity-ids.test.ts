/**
 * payloadEntityIds — the free entity-id extraction from the base
 * /transactions/sync payload (2026-07-22), mirroring the billed Enrich
 * call's column semantics so the two sources are interchangeable at the
 * transactions-INSERT stamp site, the rule matcher, the AI flip-flop
 * guard, and goal/debt transaction links.
 *
 * Contract under test:
 *   - top-level merchant_entity_id wins for the merchant slot;
 *   - a type==='merchant' counterparty backs BOTH slots (matching Enrich,
 *     whose counterparties[0] for an ordinary merchant IS the merchant);
 *   - payment_app / marketplace-only payloads leave the counterparty slot
 *     NULL — the recipient of a pass-through is Enrich's job, and a payment
 *     app's own entity id there would poison recipient-keyed rules.
 */

import { payloadEntityIds } from "@/lib/plaid/sync";

describe("payloadEntityIds", () => {
  it("returns nulls when the payload carries no entity information", () => {
    expect(payloadEntityIds({})).toEqual({
      merchantEntityId: null,
      counterpartyEntityId: null,
    });
    expect(payloadEntityIds({ counterparties: [] })).toEqual({
      merchantEntityId: null,
      counterpartyEntityId: null,
    });
  });

  it("uses the top-level merchant_entity_id and mirrors it via the merchant counterparty", () => {
    // The common single-merchant case (e.g. Amazon): the merchant-type
    // counterparty is the merchant itself, so both slots carry its entity —
    // exactly what Enrich stamps for an ordinary merchant.
    const out = payloadEntityIds({
      merchant_entity_id: "ent-amazon",
      counterparties: [
        { name: "Amazon", type: "merchant", entity_id: "ent-amazon" },
      ],
    });
    expect(out).toEqual({
      merchantEntityId: "ent-amazon",
      counterpartyEntityId: "ent-amazon",
    });
  });

  it("falls back to the merchant-type counterparty when top-level id is absent", () => {
    const out = payloadEntityIds({
      counterparties: [
        { name: "Burger King", type: "merchant", entity_id: "ent-bk" },
      ],
    });
    expect(out).toEqual({
      merchantEntityId: "ent-bk",
      counterpartyEntityId: "ent-bk",
    });
  });

  it("marketplace rows: the actual merchant fills both slots, not the marketplace", () => {
    const out = payloadEntityIds({
      merchant_entity_id: "ent-bk",
      counterparties: [
        { name: "DoorDash", type: "marketplace", entity_id: "ent-dd" },
        { name: "Burger King", type: "merchant", entity_id: "ent-bk" },
      ],
    });
    expect(out).toEqual({
      merchantEntityId: "ent-bk",
      counterpartyEntityId: "ent-bk",
    });
  });

  it("payment_app-only rows leave the counterparty slot null for Enrich to resolve", () => {
    const out = payloadEntityIds({
      merchant_entity_id: "ent-venmo",
      counterparties: [
        { name: "Venmo", type: "payment_app", entity_id: "ent-venmo" },
      ],
    });
    expect(out).toEqual({
      merchantEntityId: "ent-venmo",
      counterpartyEntityId: null,
    });
  });

  it("ignores a merchant-type counterparty with no entity id", () => {
    const out = payloadEntityIds({
      counterparties: [{ name: "Corner Deli", type: "merchant" }],
    });
    expect(out).toEqual({
      merchantEntityId: null,
      counterpartyEntityId: null,
    });
  });
});
