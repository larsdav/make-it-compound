/**
 * resolveHouseholdTxnOwner (lib/budget-methods/txn-owner.ts) — the writer gate
 * every manual budget-method write path uses (the 4 mapping routes, the
 * transactions-page recategorize, the PYF flag). It resolves which household
 * member owns a transaction so the mapping row is stamped under that member
 * (the spend read keys on (user_id, transaction_id)), and DOUBLES as a
 * visibility check: a transaction not in the viewer's household → null → 404.
 */

import { createMockEnv, type MockD1 } from "../../../__mocks__/cfEnvMock";
import { resolveHouseholdTxnOwner } from "@/lib/budget-methods/txn-owner";

function primeScope(env: ReturnType<typeof createMockEnv>, members: string[]) {
  // getHouseholdReadScope: KV miss → profile read (household_id/owner_id) →
  // members read. (React cache() is a transparent pass-through outside a
  // request, so each call recomputes from these mocks.)
  (env.KV_CACHE.get as jest.Mock).mockResolvedValue(null);
  const core = env.DB_CORE as unknown as MockD1;
  core._stmt.first.mockResolvedValueOnce({ household_id: "hh", owner_id: members[0] });
  core._stmt.all.mockResolvedValueOnce({
    results: members.map((id) => ({ id })), meta: {}, success: true,
  });
}

describe("resolveHouseholdTxnOwner", () => {
  it("returns the partner's id when the transaction belongs to the partner", async () => {
    const env = createMockEnv();
    primeScope(env, ["owner", "partner"]);
    const ledger = env.DB_LEDGER as unknown as MockD1;
    ledger._stmt.first.mockResolvedValueOnce({ user_id: "partner" });

    const writerId = await resolveHouseholdTxnOwner(env as never, "owner", "txn-belongs-to-partner");
    expect(writerId).toBe("partner");

    // The ledger lookup is scoped to the household member set.
    const ledgerBinds = ledger._stmt.bind.mock.calls.flat();
    expect(ledgerBinds).toContain("txn-belongs-to-partner");
    expect(ledgerBinds).toContain("owner");
    expect(ledgerBinds).toContain("partner");
  });

  it("returns the viewer's own id for their own transaction", async () => {
    const env = createMockEnv();
    primeScope(env, ["owner", "partner"]);
    (env.DB_LEDGER as unknown as MockD1)._stmt.first.mockResolvedValueOnce({ user_id: "owner" });
    expect(await resolveHouseholdTxnOwner(env as never, "owner", "txn-owner")).toBe("owner");
  });

  it("returns null when the transaction is not in the household (→ 404 upstream)", async () => {
    const env = createMockEnv();
    primeScope(env, ["owner", "partner"]);
    (env.DB_LEDGER as unknown as MockD1)._stmt.first.mockResolvedValueOnce(null);
    expect(await resolveHouseholdTxnOwner(env as never, "owner", "someone-elses-txn")).toBeNull();
  });
});
