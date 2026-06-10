/**
 * Tests for the transfer-pairing heuristic matcher.
 *
 * matchPairs is the pure algorithmic core — no env mock required.
 * It receives a list of candidate transactions and returns probable
 * pair suggestions per the rules in lib/transfers/pairing.ts.
 */

import { matchPairs, findHeuristicPairs } from "@/lib/transfers/pairing";
import { createMockEnv } from "../../../__mocks__/cfEnvMock";

const env = createMockEnv();

jest.mock("@/lib/db/ledger", () => ({
  ledgerForUser: jest.fn().mockImplementation(() => env.DB_LEDGER),
}));

function tx(
  id: string,
  account: string,
  amount: number,
  date: string,
  name = "Transfer",
): {
  id: string;
  account_id: string;
  amount_cents: number;
  date: string;
  name: string;
  merchant_name: string | null;
} {
  return {
    id,
    account_id:    account,
    amount_cents:  amount,
    date,
    name,
    merchant_name: null,
  };
}

describe("matchPairs", () => {
  it("pairs an obvious same-day account-to-account transfer at high-ish confidence", () => {
    const candidates = [
      tx("a", "checking", 50000,  "2026-05-20", "TRANSFER TO SAVINGS"),
      tx("b", "savings",  -50000, "2026-05-20", "TRANSFER FROM CHECKING"),
    ];
    const out = matchPairs(candidates, 50);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({
      outflowTxnId: "a",
      inflowTxnId:  "b",
      amountCents:  50000,
      confidence:   "medium",   // same-day OR transferish wording → medium
    });
  });

  it("does NOT pair two txns on the same account (same account is never an external transfer)", () => {
    const candidates = [
      tx("a", "checking", 50000,  "2026-05-20"),
      tx("b", "checking", -50000, "2026-05-20"),
    ];
    expect(matchPairs(candidates, 50)).toEqual([]);
  });

  it("does NOT pair when amounts differ even by one cent", () => {
    const candidates = [
      tx("a", "checking", 50000,  "2026-05-20"),
      tx("b", "savings",  -49999, "2026-05-20"),
    ];
    expect(matchPairs(candidates, 50)).toEqual([]);
  });

  it("requires opposite signs — two outflows are not a transfer", () => {
    const candidates = [
      tx("a", "checking", 50000, "2026-05-20"),
      tx("b", "savings",  50000, "2026-05-20"),
    ];
    expect(matchPairs(candidates, 50)).toEqual([]);
  });

  it("respects the ±3-day window — 4 days apart is NOT a pair", () => {
    const candidates = [
      tx("a", "checking", 50000,  "2026-05-20"),
      tx("b", "savings",  -50000, "2026-05-24"),
    ];
    expect(matchPairs(candidates, 50)).toEqual([]);
  });

  it("accepts a 3-day delay with low confidence (no transferish wording, different day)", () => {
    const candidates = [
      tx("a", "checking", 50000,  "2026-05-20", "ACH OUT"),
      tx("b", "savings",  -50000, "2026-05-23", "ACH IN"),
    ];
    const out = matchPairs(candidates, 50);
    expect(out).toHaveLength(1);
    expect(out[0]!.confidence).toBe("low");
  });

  // ── Entity-id confidence upgrades (migration 0024 + Enrich path) ─────────
  describe("Plaid Enrich entity-id confidence (migration 0024)", () => {
    function txEntity(
      id: string, account: string, amount: number, date: string,
      entityId: string | null = null,
      counterpartyEntityId: string | null = null,
      name = "ACH",
    ) {
      return {
        id,
        account_id:             account,
        amount_cents:           amount,
        date,
        name,
        merchant_name:          null,
        merchant_entity_id:     entityId,
        counterparty_entity_id: counterpartyEntityId,
      };
    }

    it("upgrades to HIGH confidence when both legs share the same merchant_entity_id", () => {
      // Same bank's ACH endpoint shows up on both sides of the transfer
      // (e.g. Chase → Chase ACH between checking + savings). Without entity
      // ids this would have been 'low' since neither name says 'transfer'.
      const out = matchPairs(
        [
          txEntity("a", "checking", 50000,  "2026-05-22", "ent_chase_ach", null, "ACH DEBIT"),
          txEntity("b", "savings",  -50000, "2026-05-23", "ent_chase_ach", null, "ACH CREDIT"),
        ],
        10,
      );
      expect(out).toHaveLength(1);
      expect(out[0]!.confidence).toBe("high");
    });

    it("upgrades to HIGH when both legs share counterparty_entity_id (Zelle-style)", () => {
      // Payment-app routes through, but the counterparty (the external
      // bank account on the other side) is the same on both legs. Same
      // pattern as a Zelle transfer between user's own accounts at
      // different institutions.
      const out = matchPairs(
        [
          txEntity("a", "checking", 75000,  "2026-05-22", "ent_zelle", "ent_external_acct", "ZELLE OUT"),
          txEntity("b", "brokerage", -75000, "2026-05-22", "ent_zelle", "ent_external_acct", "ZELLE IN"),
        ],
        10,
      );
      expect(out[0]!.confidence).toBe("high");
    });

    it("stays at MEDIUM when entity_ids are null but wording is transfer-ish", () => {
      // Pre-Enrich row — no entity ids. Falls back to the regex.
      const out = matchPairs(
        [
          txEntity("a", "checking", 50000,  "2026-05-22", null, null, "TRANSFER TO SAVINGS"),
          txEntity("b", "savings",  -50000, "2026-05-22", null, null, "TRANSFER FROM CHECKING"),
        ],
        10,
      );
      expect(out[0]!.confidence).toBe("medium");
    });

    it("does NOT upgrade when only one leg has an entity_id", () => {
      // Mismatched data — one leg enriched, the other not. The matcher
      // should treat this conservatively and not promote confidence
      // based on a one-sided signal.
      const out = matchPairs(
        [
          txEntity("a", "checking", 50000,  "2026-05-22", "ent_chase", null, "ACH OUT"),
          txEntity("b", "savings",  -50000, "2026-05-23", null,         null, "ACH IN"),
        ],
        10,
      );
      expect(out[0]!.confidence).toBe("low");
    });

    it("does NOT upgrade when entity_ids differ between legs", () => {
      // Different banks on each side — could be a real bank transfer
      // but the matcher can't confirm via entity match. Falls back to
      // the regex/same-day signal.
      const out = matchPairs(
        [
          txEntity("a", "checking", 50000,  "2026-05-22", "ent_chase",   null, "ACH OUT"),
          txEntity("b", "savings",  -50000, "2026-05-23", "ent_capone",  null, "ACH IN"),
        ],
        10,
      );
      expect(out[0]!.confidence).toBe("low");
    });
  });

  it("picks the closest-dated match when multiple opposite legs are in the bucket", () => {
    const candidates = [
      tx("a", "checking", 50000,  "2026-05-20"),
      tx("b", "savings",  -50000, "2026-05-23"),   // 3 days off
      tx("c", "savings",  -50000, "2026-05-21"),   // 1 day off — should win
    ];
    const out = matchPairs(candidates, 50);
    expect(out).toHaveLength(1);
    expect(out[0]!.inflowTxnId).toBe("c");
  });

  it("does NOT double-claim a leg already paired in this pass", () => {
    const candidates = [
      tx("a", "checking", 50000,  "2026-05-20"),
      tx("b", "savings",  -50000, "2026-05-20"),
      tx("c", "money_mkt", -50000, "2026-05-20"),
    ];
    const out = matchPairs(candidates, 50);
    expect(out).toHaveLength(1);   // only one pair, not two — b can't be reused
  });

  it("ignores zero-amount entries (shouldn't match anything)", () => {
    const candidates = [
      tx("a", "checking", 0, "2026-05-20"),
      tx("b", "savings",  0, "2026-05-20"),
    ];
    expect(matchPairs(candidates, 50)).toEqual([]);
  });

  it("bumps confidence to medium when transferish wording appears on either leg", () => {
    const candidates = [
      tx("a", "checking", 50000,  "2026-05-20", "Random outgoing"),
      tx("b", "savings",  -50000, "2026-05-22", "XFER FROM CHECKING"),
    ];
    const out = matchPairs(candidates, 50);
    expect(out[0]!.confidence).toBe("medium");
  });

  it("respects the limit parameter", () => {
    const candidates = [
      tx("a1", "checking", 100, "2026-05-20"),
      tx("b1", "savings",  -100, "2026-05-20"),
      tx("a2", "checking", 200, "2026-05-20"),
      tx("b2", "savings",  -200, "2026-05-20"),
      tx("a3", "checking", 300, "2026-05-20"),
      tx("b3", "savings",  -300, "2026-05-20"),
    ];
    expect(matchPairs(candidates, 2)).toHaveLength(2);
  });
});

describe("findHeuristicPairs — rejection suppression", () => {
  // Route the two SELECTs findHeuristicPairs issues by SQL content:
  //   • candidate scan over `transactions`
  //   • rejected-pair lookup (status = 'rejected')
  function setupLedger(opts: {
    candidates: Array<ReturnType<typeof tx>>;
    rejected: Array<{ outflow_txn_id: string; inflow_txn_id: string }>;
  }) {
    env.DB_LEDGER.prepare.mockImplementation((sql: string) => {
      const isRejected = /status = 'rejected'/.test(sql);
      const stmt = {
        bind: jest.fn(),
        all: jest.fn().mockResolvedValue({
          success: true,
          meta: {},
          results: isRejected ? opts.rejected : opts.candidates,
        }),
        first: jest.fn().mockResolvedValue(null),
      };
      stmt.bind.mockReturnValue(stmt);
      return stmt;
    });
  }

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("re-suggests a heuristic pair when nothing was rejected", async () => {
    setupLedger({
      candidates: [
        tx("a", "checking", 1000, "2026-06-06", "CITY OF BLAINE"),
        tx("b", "savings",  -1000, "2026-06-03", "NATIONAL MARROW"),
      ],
      rejected: [],
    });
    const out = await findHeuristicPairs("user-1", env as never);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ outflowTxnId: "a", inflowTxnId: "b" });
  });

  it("does NOT re-suggest a pair the user already rejected (orientation-independent)", async () => {
    setupLedger({
      candidates: [
        tx("a", "checking", 1000, "2026-06-06", "CITY OF BLAINE"),
        tx("b", "savings",  -1000, "2026-06-03", "NATIONAL MARROW"),
      ],
      // Stored with legs in the reverse order to prove orientation-independence.
      rejected: [{ outflow_txn_id: "b", inflow_txn_id: "a" }],
    });
    const out = await findHeuristicPairs("user-1", env as never);
    expect(out).toEqual([]);
  });
});
