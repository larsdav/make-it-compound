/**
 * Tests for runPlusUpsellCron (src/workers/cron/plus-upsell.ts) — the weekly
 * Base→Plus upsell (one email, once ever per user).
 *
 * Guarantees:
 *   • the scan targets BASE-tier granting subs (status active/trialing +
 *     plan_tier='base'), applies the standard consumer-drip gates (role NOT
 *     IN coach/admin — which also excludes the founder-admin — deletion
 *     guard, product_updates unsubscribe), and excludes household members
 *     whose OWNER holds a granting Plus sub via NOT EXISTS (they inherit
 *     Plus — a LEFT-JOIN NOT(...) would NULL-drop every non-household user)
 *   • angle selection picks the STRONGEST signal present: manual
 *     account_holdings (ledger probe) wins over a manually-valued property;
 *     neither signal → no send; the ledger probe filters source != 'plaid'
 *   • once EVER per user across BOTH angles (notification_log LIKE
 *     'plus_upsell:%'), dedup INSERT written AFTER the enqueue
 *   • a per-user failure neither aborts the run nor writes the dedup row
 */

import { createMockEnv } from "../../../../__mocks__/cfEnvMock";
import { runPlusUpsellCron } from "@/src/workers/cron/plus-upsell";
import { PLUS_UPSELL_SUBJECTS } from "@/lib/email/templates/plus-upsell";

type Candidate = { user_id: string; full_name: string | null; has_manual_property: number };

function candidate(overrides: Partial<Candidate> = {}): Candidate {
  return { user_id: "user-1", full_name: "Jane Doe", has_manual_property: 0, ...overrides };
}

function withCandidates(env: ReturnType<typeof createMockEnv>, rows: Candidate[]) {
  env.DB_CORE._stmt.all
    .mockResolvedValueOnce({ results: rows, meta: {}, success: true })
    .mockResolvedValue({ results: [], meta: {}, success: true });
}

/** Make the manual-holdings ledger probe hit (angle 'investments'). */
function withManualHoldings(env: ReturnType<typeof createMockEnv>) {
  env.DB_LEDGER._stmt.first.mockResolvedValue({ hit: 1 });
}

beforeEach(() => {
  jest.clearAllMocks();
});

it("scan targets base-tier granting subs and applies the standard gates", async () => {
  const env = createMockEnv();

  await runPlusUpsellCron(env as never);

  const sql = env.DB_CORE.prepare.mock.calls[0][0] as string;
  expect(sql).toContain("s.status IN ('active','trialing')");
  expect(sql).toContain("s.plan_tier = 'base'");
  // Consumer-drip role gate — also excludes the founder-admin (role='admin').
  expect(sql).toContain("p.role NOT IN ('coach','admin')");
  expect(sql).toContain("p.deletion_scheduled_at IS NULL");
  expect(sql).toContain("COALESCE(np.product_updates_enabled, 1) = 1");
  // Household member inheriting the owner's Plus is NOT base — NOT EXISTS,
  // never a LEFT-JOIN NOT(...) (NULL propagation drops non-household users).
  expect(sql).toMatch(
    /NOT EXISTS \(\s*SELECT 1 FROM households h\s*JOIN subscriptions os ON os\.user_id = h\.owner_id\s*WHERE h\.id = p\.household_id AND h\.owner_id <> p\.id\s*AND os\.status IN \('active','trialing'\) AND os\.plan_tier = 'plus'\s*\)/,
  );
  // The property signal is computed in the scan (manually-valued = AVM off).
  expect(sql).toContain("a.subtype = 'property'");
  expect(sql).toContain("a.home_value_auto_sync = 0");
  // Keyset pagination.
  expect(sql).toContain("p.id > ?");
  expect(env.EMAIL_QUEUE.send).not.toHaveBeenCalled();
});

it("prefers the investments angle when manual holdings exist (even with a manual property too)", async () => {
  const env = createMockEnv();
  withCandidates(env, [candidate({ has_manual_property: 1 })]);
  withManualHoldings(env);

  await runPlusUpsellCron(env as never);

  expect(env.EMAIL_QUEUE.send).toHaveBeenCalledTimes(1);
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
  withCandidates(env, [candidate({ has_manual_property: 1 })]);
  // DB_LEDGER.first defaults to null → no manual holdings.

  await runPlusUpsellCron(env as never);

  expect(env.EMAIL_QUEUE.send).toHaveBeenCalledWith(
    expect.objectContaining({ angle: "property" }),
  );
});

it("skips a base user with NO Plus-demand signal (no send, no dedup row)", async () => {
  const env = createMockEnv();
  withCandidates(env, [candidate({ has_manual_property: 0 })]);

  await runPlusUpsellCron(env as never);

  expect(env.EMAIL_QUEUE.send).not.toHaveBeenCalled();
  expect(env.DB_CORE._stmt.run).not.toHaveBeenCalled();
});

it("writes the once-ever dedup row AFTER the enqueue, angle recorded in the subject", async () => {
  const env = createMockEnv();
  withCandidates(env, [candidate()]);
  withManualHoldings(env);

  await runPlusUpsellCron(env as never);

  expect(env.DB_CORE._stmt.run).toHaveBeenCalledTimes(1);
  // Bind calls on DB_CORE: [0] scan, [1] alreadySent, [2] the dedup INSERT.
  const insertArgs = env.DB_CORE._stmt.bind.mock.calls[2];
  expect(insertArgs[1]).toBe("user-1");
  expect(insertArgs[3]).toBe(`plus_upsell:investments:${PLUS_UPSELL_SUBJECTS.investments}`);
});

it("once ever per USER, not per angle — any prior plus_upsell:% row skips", async () => {
  const env = createMockEnv();
  withCandidates(env, [candidate({ has_manual_property: 1 })]);
  withManualHoldings(env);
  // alreadySent (DB_CORE.first) hits — e.g. a prior send under the OTHER angle.
  env.DB_CORE._stmt.first.mockResolvedValue({ hit: 1 });

  await runPlusUpsellCron(env as never);

  expect(env.EMAIL_QUEUE.send).not.toHaveBeenCalled();
  expect(env.DB_CORE._stmt.run).not.toHaveBeenCalled();
  // The dedup lookup matches ANY angle.
  const dedupSql = env.DB_CORE.prepare.mock.calls[1][0] as string;
  expect(dedupSql).toContain("email_subject LIKE 'plus_upsell:%'");
});

it("greets 'there' when the profile has no full_name", async () => {
  const env = createMockEnv();
  withCandidates(env, [candidate({ full_name: null })]);
  withManualHoldings(env);

  await runPlusUpsellCron(env as never);

  expect(env.EMAIL_QUEUE.send).toHaveBeenCalledWith(
    expect.objectContaining({ firstName: "there" }),
  );
});

it("a failed enqueue neither writes that user's dedup row nor aborts the run", async () => {
  const env = createMockEnv();
  withCandidates(env, [
    candidate({ user_id: "user-1", full_name: "Ann A" }),
    candidate({ user_id: "user-2", full_name: "Bob B" }),
  ]);
  withManualHoldings(env);
  env.EMAIL_QUEUE.send
    .mockRejectedValueOnce(new Error("queue down"))
    .mockResolvedValueOnce(undefined);

  await runPlusUpsellCron(env as never);

  expect(env.EMAIL_QUEUE.send).toHaveBeenCalledTimes(2);
  // Exactly ONE dedup insert (user-2); user-1 retries next week.
  expect(env.DB_CORE._stmt.run).toHaveBeenCalledTimes(1);
  const lastInsert = env.DB_CORE._stmt.bind.mock.calls.at(-1)!;
  expect(lastInsert[1]).toBe("user-2");
});
