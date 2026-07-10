/**
 * Tests for src/workers/cron/plus-upsell.ts — the weekly Base→Plus upsell
 * (one email, once ever per user), split into a producer (`runPlusUpsellCron`)
 * and a per-user fanout consumer (`plusUpsellOneUser`) in the 2026-07-10 perf
 * audit (the old inline `for(;;)` scan ran dedup/angle/send/insert for every
 * row of every page inside ONE cron invocation).
 *
 * Producer guarantees:
 *   • the scan targets BASE-tier granting subs (status active/trialing +
 *     plan_tier='base'), applies the standard consumer-drip gates (role NOT
 *     IN coach/admin — which also excludes the founder-admin — deletion
 *     guard, product_updates unsubscribe), and excludes household members
 *     whose OWNER holds a granting Plus sub via NOT EXISTS (they inherit
 *     Plus — a LEFT-JOIN NOT(...) would NULL-drop every non-household user)
 *   • it enqueues one FANOUT_QUEUE message per candidate id (no per-user work
 *     inline) and is keyset-paginated
 *
 * Consumer (plusUpsellOneUser) guarantees:
 *   • angle selection picks the STRONGEST signal present: manual
 *     account_holdings (ledger probe) wins over a manually-valued property;
 *     neither signal → no send; the ledger probe filters source != 'plaid'
 *   • once EVER per user across BOTH angles (notification_log LIKE
 *     'plus_upsell:%'), dedup INSERT written AFTER the enqueue
 *   • a thrown error (queue down, D1 blip) leaves no dedup row — the fanout
 *     queue's own retry owns recovery, so per-user isolation no longer needs
 *     a local try/catch (each user is already its own message)
 */

import { createMockEnv } from "../../../../__mocks__/cfEnvMock";
import { runPlusUpsellCron, plusUpsellOneUser } from "@/src/workers/cron/plus-upsell";
import { PLUS_UPSELL_SUBJECTS } from "@/lib/email/templates/plus-upsell";

beforeEach(() => {
  jest.clearAllMocks();
});

describe("runPlusUpsellCron — producer scan", () => {
  it("scan targets base-tier granting subs and applies the standard gates, keyset-paginated", async () => {
    const env = createMockEnv();

    await runPlusUpsellCron(env as never);

    const sql = env.DB_CORE.prepare.mock.calls[0][0] as string;
    expect(sql).toContain("s.status IN ('active','trialing')");
    expect(sql).toContain("s.plan_tier = 'base'");
    // Consumer-drip role gate — also excludes the founder-admin.
    expect(sql).toContain("p.role NOT IN ('coach','admin')");
    expect(sql).toContain("p.deletion_scheduled_at IS NULL");
    expect(sql).toContain("COALESCE(np.product_updates_enabled, 1) = 1");
    // Household member inheriting the owner's Plus is NOT base — NOT EXISTS,
    // never a LEFT-JOIN NOT(...) (NULL propagation drops non-household users).
    expect(sql).toMatch(
      /NOT EXISTS \(\s*SELECT 1 FROM households h\s*JOIN subscriptions os ON os\.user_id = h\.owner_id\s*WHERE h\.id = p\.household_id AND h\.owner_id <> p\.id\s*AND os\.status IN \('active','trialing'\) AND os\.plan_tier = 'plus'\s*\)/,
    );
    // Keyset pagination.
    expect(sql).toContain("p.id > ?");
    // Producer does NOT compute the property angle inline anymore — that
    // moved into the consumer's own hasManualProperty probe.
    expect(sql).not.toContain("home_value_auto_sync");
    expect(env.EMAIL_QUEUE.send).not.toHaveBeenCalled();
  });

  it("enqueues one FANOUT_QUEUE message per candidate id, no per-user work inline", async () => {
    const env = createMockEnv();
    env.DB_CORE._stmt.all
      .mockResolvedValueOnce({ results: [{ user_id: "user-1" }, { user_id: "user-2" }], meta: {}, success: true })
      .mockResolvedValue({ results: [], meta: {}, success: true });

    await runPlusUpsellCron(env as never);

    expect(env.FANOUT_QUEUE.sendBatch).toHaveBeenCalledTimes(1);
    const batch = env.FANOUT_QUEUE.sendBatch.mock.calls[0][0] as Array<{ body: unknown }>;
    expect(batch.map((m) => m.body)).toEqual([
      { kind: "plus_upsell", userId: "user-1" },
      { kind: "plus_upsell", userId: "user-2" },
    ]);
    // No per-user reads/sends/writes happened in the producer.
    expect(env.EMAIL_QUEUE.send).not.toHaveBeenCalled();
    expect(env.DB_CORE._stmt.run).not.toHaveBeenCalled();
  });

  it("logs and no-ops when FANOUT_QUEUE is unbound", async () => {
    const env = createMockEnv();
    const withoutFanout = { ...env, FANOUT_QUEUE: undefined };

    await runPlusUpsellCron(withoutFanout as never);

    expect(env.DB_CORE.prepare).not.toHaveBeenCalled();
  });
});

describe("plusUpsellOneUser — fanout consumer", () => {
  function withProfile(env: ReturnType<typeof createMockEnv>, fullName: string | null) {
    env.DB_CORE._stmt.first.mockImplementation(async () => ({ full_name: fullName }));
  }

  it("prefers the investments angle when manual holdings exist (even with a manual property too)", async () => {
    const env = createMockEnv();
    // alreadySent -> no hit (Once — the profile lookup below is call #2).
    env.DB_CORE._stmt.first.mockResolvedValueOnce(null);
    env.DB_LEDGER._stmt.first.mockResolvedValue({ hit: 1 }); // hasManualHoldings
    withProfile(env, "Jane Doe");

    await plusUpsellOneUser("user-1", env as never);

    expect(env.EMAIL_QUEUE.send).toHaveBeenCalledWith({
      type:      "plus_upsell",
      userId:    "user-1",
      firstName: "Jane",
      angle:     "investments",
    });
    // The ledger probe filters out the rows Plaid itself wrote.
    const ledgerSql = env.DB_LEDGER.prepare.mock.calls[0][0] as string;
    expect(ledgerSql).toContain("account_holdings");
    expect(ledgerSql).toContain("(source IS NULL OR source != 'plaid')");
  });

  it("falls back to the property angle when only the manual property signal exists", async () => {
    const env = createMockEnv();
    // DB_LEDGER.first defaults to null -> no manual holdings.
    // DB_CORE.first: alreadySent -> null, hasManualProperty -> hit, profile -> name.
    env.DB_CORE._stmt.first
      .mockResolvedValueOnce(null)          // alreadySent
      .mockResolvedValueOnce({ hit: 1 })    // hasManualProperty
      .mockResolvedValueOnce({ full_name: "Ann A" }); // profile lookup

    await plusUpsellOneUser("user-1", env as never);

    expect(env.EMAIL_QUEUE.send).toHaveBeenCalledWith(
      expect.objectContaining({ angle: "property" }),
    );
    const propertySql = env.DB_CORE.prepare.mock.calls.find((c) =>
      String(c[0]).includes("a.subtype = 'property'"),
    )?.[0] as string;
    expect(propertySql).toContain("a.home_value_auto_sync = 0");
  });

  it("skips a user with NO Plus-demand signal (no send, no dedup row, no profile lookup)", async () => {
    const env = createMockEnv();
    env.DB_CORE._stmt.first
      .mockResolvedValueOnce(null) // alreadySent
      .mockResolvedValueOnce(null); // hasManualProperty
    // hasManualHoldings defaults to null (no hit) too.

    await plusUpsellOneUser("user-1", env as never);

    expect(env.EMAIL_QUEUE.send).not.toHaveBeenCalled();
    expect(env.DB_CORE._stmt.run).not.toHaveBeenCalled();
  });

  it("writes the once-ever dedup row AFTER the enqueue, angle recorded in the subject", async () => {
    const env = createMockEnv();
    env.DB_CORE._stmt.first.mockResolvedValueOnce(null); // alreadySent
    env.DB_LEDGER._stmt.first.mockResolvedValue({ hit: 1 }); // hasManualHoldings
    withProfile(env, "Jane Doe");

    await plusUpsellOneUser("user-1", env as never);

    expect(env.DB_CORE._stmt.run).toHaveBeenCalledTimes(1);
    const insertArgs = env.DB_CORE._stmt.bind.mock.calls.at(-1)!;
    expect(insertArgs[1]).toBe("user-1");
    expect(insertArgs[3]).toBe(`plus_upsell:investments:${PLUS_UPSELL_SUBJECTS.investments}`);
  });

  it("once ever per USER, not per angle — any prior plus_upsell:% row skips before any angle probe", async () => {
    const env = createMockEnv();
    // alreadySent hits — e.g. a prior send under the OTHER angle.
    env.DB_CORE._stmt.first.mockResolvedValueOnce({ hit: 1 });

    await plusUpsellOneUser("user-1", env as never);

    expect(env.EMAIL_QUEUE.send).not.toHaveBeenCalled();
    expect(env.DB_CORE._stmt.run).not.toHaveBeenCalled();
    expect(env.DB_LEDGER.prepare).not.toHaveBeenCalled(); // never reached the angle probe
    const dedupSql = env.DB_CORE.prepare.mock.calls[0][0] as string;
    expect(dedupSql).toContain("email_subject LIKE 'plus_upsell:%'");
  });

  it("greets 'there' when the profile has no full_name", async () => {
    const env = createMockEnv();
    env.DB_CORE._stmt.first.mockResolvedValueOnce(null); // alreadySent
    env.DB_LEDGER._stmt.first.mockResolvedValue({ hit: 1 }); // hasManualHoldings
    withProfile(env, null);

    await plusUpsellOneUser("user-1", env as never);

    expect(env.EMAIL_QUEUE.send).toHaveBeenCalledWith(
      expect.objectContaining({ firstName: "there" }),
    );
  });

  it("a thrown send error propagates (no dedup row) so the fanout queue retries the message", async () => {
    const env = createMockEnv();
    env.DB_CORE._stmt.first.mockResolvedValueOnce(null); // alreadySent
    env.DB_LEDGER._stmt.first.mockResolvedValue({ hit: 1 }); // hasManualHoldings
    env.EMAIL_QUEUE.send.mockRejectedValueOnce(new Error("queue down"));

    await expect(plusUpsellOneUser("user-1", env as never)).rejects.toThrow("queue down");
    expect(env.DB_CORE._stmt.run).not.toHaveBeenCalled();
  });
});
