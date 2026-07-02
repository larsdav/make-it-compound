/**
 * Tests for lib/anomaly-spending.ts — detectAndNotifySpendingAnomalies.
 *
 * Covers:
 *   1. A category ≥ THRESHOLD% above its 3-month average fires a per-member
 *      in-app notification (with a deterministic `dedupeId`) and a single
 *      spending-anomaly email.
 *   2. The friendly budget email helper is used — NOT the security
 *      "unusual activity" helper.
 *   3. Income + transfer categories never fire.
 *   4. A category under THRESHOLD% never fires.
 *   5. Household fan-out: notify() is called once per household member with
 *      a per-member dedupeId; the email goes to each member too.
 *   6. Detection never throws — a DB failure is swallowed.
 */

import { createMockEnv } from "../../__mocks__/cfEnvMock";

const env = createMockEnv();

jest.mock("@/lib/cf-context", () => ({
  getEnv:      () => env,
  getEnvAsync: () => Promise.resolve(env),
  waitUntil:   (p: Promise<unknown>) => { void p.catch(() => undefined); },
}));

const mockNotify = jest.fn().mockResolvedValue("notif-id");
const mockNotificationExists = jest.fn().mockResolvedValue(false);
// Batched dedup check (replaces per-member notificationExists in the detector).
// Default: nothing already notified → empty set.
const mockExistingNotificationIds = jest.fn(async (_ids: string[]) => new Set<string>());
jest.mock("@/lib/notifications", () => ({
  notify: (...args: unknown[]) => mockNotify(...args),
  notificationExists: (...args: unknown[]) => mockNotificationExists(...args),
  existingNotificationIds: (...args: unknown[]) => mockExistingNotificationIds(...args as [string[]]),
}));

const mockNarrate = jest.fn().mockResolvedValue("Gas spending jumped this month — worth a look.");
jest.mock("@/lib/ai/anomaly-narration", () => ({
  narrateAnomaly: (...args: unknown[]) => mockNarrate(...args),
}));

// Notification prefs gate — default all-enabled so the email loop runs.
// Per-test override via mockGetPrefs.mockResolvedValueOnce({...}) when needed.
const mockGetPrefs = jest.fn().mockResolvedValue({ emailAnomalyEnabled: true });
jest.mock("@/lib/notification-prefs", () => ({
  getNotificationPrefs: (...args: unknown[]) => mockGetPrefs(...args),
}));

const mockSpendingEmail = jest.fn().mockResolvedValue(undefined);
jest.mock("@/lib/email", () => ({
  sendSpendingAnomalyEmail: (...args: unknown[]) => mockSpendingEmail(...args),
}));

// Deterministic hash so the dedupe-id seed doesn't depend on crypto.subtle.
jest.mock("@/lib/crypto", () => ({
  sha256Hex: (input: string) => Promise.resolve(`hash(${input})`),
}));

// Household scope is configurable per-test via a mutable holder.
let scopeUserIds = ["user-1"];
jest.mock("@/lib/household", () => ({
  getHouseholdReadScope: () =>
    Promise.resolve({ userIds: scopeUserIds, isShared: scopeUserIds.length > 1, ownerId: null, householdId: scopeUserIds.length > 1 ? "hh" : null }),
  householdScopeSql: () => ({ whereClause: "t.user_id = ?", binds: scopeUserIds }),
}));

jest.mock("@/lib/categories/system", () => ({
  getTransferCategoryIds: () => Promise.resolve([] as string[]),
  transferExclusionClause: () => ({ sql: "", binds: [] as string[] }),
  cashflowExclusionClauseForUsers: () => Promise.resolve({ sql: "", binds: [] as string[] }),
}));

// Budget-method gate. Default non-PYF so detection runs; a per-test override
// sets framedMethodValue = "pay_yourself_first" to exercise the PYF suppression.
let framedMethodValue: string | null = "three_buckets";
jest.mock("@/lib/budget-methods/page-context", () => ({
  getMethodPageContext: () => Promise.resolve(framedMethodValue ? { setup: {} } : null),
  framedMethod: () => framedMethodValue,
}));

const mockGetUserById = jest.fn();
jest.mock("@/lib/auth/admin", () => ({
  createAdminClient: () => ({
    auth: { admin: { getUserById: (...args: unknown[]) => mockGetUserById(...args) } },
  }),
}));

import { detectAndNotifySpendingAnomalies } from "@/lib/anomaly-spending";

/** Drive the two DB queries the detector runs: the ledger aggregate + the
 *  core category lookup. */
function primeQueries(opts: {
  agg: Array<{ category_id: string; current_cents: number; prev_3mo_cents: number }>;
  cats: Array<{ id: string; name: string; is_income: number; kind: string }>;
}) {
  env.DB_LEDGER._stmt.all.mockResolvedValue({ results: opts.agg, meta: {}, success: true });
  env.DB_CORE._stmt.all.mockResolvedValue({ results: opts.cats, meta: {}, success: true });
}

beforeEach(() => {
  jest.clearAllMocks();
  scopeUserIds = ["user-1"];
  framedMethodValue = "three_buckets";
  mockNarrate.mockResolvedValue("Gas spending jumped this month — worth a look.");
  mockNotify.mockResolvedValue("notif-id");
  mockNotificationExists.mockResolvedValue(false);
  mockExistingNotificationIds.mockImplementation(async () => new Set<string>());
  mockGetUserById.mockResolvedValue({ data: { user: { email: "user-1@test.com" } } });
});

describe("detectAndNotifySpendingAnomalies", () => {
  it("fires a notification + spending email for a category above threshold", async () => {
    // current 4000 vs avg 1000 (prev_3mo 3000) → +300%.
    primeQueries({
      agg: [{ category_id: "cat-gas", current_cents: 4000_00, prev_3mo_cents: 3000_00 }],
      cats: [{ id: "cat-gas", name: "Gas", is_income: 0, kind: "expense" }],
    });

    await detectAndNotifySpendingAnomalies("user-1");

    expect(mockNotify).toHaveBeenCalledTimes(1);
    expect(mockNotify).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: "user-1",
        type: "spending_anomaly",
        title: expect.stringContaining("Gas"),
        actionUrl: "/app/transactions",
        dedupeId: expect.stringMatching(/^spend_anom_/),
      }),
      // notify() now receives the resolved env as a second arg (consumer-path fix).
      expect.anything(),
    );

    expect(mockSpendingEmail).toHaveBeenCalledTimes(1);
    expect(mockSpendingEmail).toHaveBeenCalledWith(
      expect.objectContaining({ email: "user-1@test.com", category: "Gas" }),
    );
  });

  it("suppresses per-category anomalies for Pay Yourself First users", async () => {
    // PYF has no transaction categories — a per-category 'Gym is up' alert
    // would name a category the user can't see anywhere in their UI. The
    // available-to-spend pace alert (checkBudgetThresholds) covers PYF instead.
    framedMethodValue = "pay_yourself_first";
    primeQueries({
      agg: [{ category_id: "cat-gym", current_cents: 4000_00, prev_3mo_cents: 3000_00 }],
      cats: [{ id: "cat-gym", name: "Gym", is_income: 0, kind: "expense" }],
    });

    await detectAndNotifySpendingAnomalies("user-1");

    expect(mockNotify).not.toHaveBeenCalled();
    expect(mockSpendingEmail).not.toHaveBeenCalled();
  });

  it("uses a deterministic per-(user, month, category) dedupeId", async () => {
    primeQueries({
      agg: [{ category_id: "cat-gas", current_cents: 4000_00, prev_3mo_cents: 3000_00 }],
      cats: [{ id: "cat-gas", name: "Gas", is_income: 0, kind: "expense" }],
    });

    await detectAndNotifySpendingAnomalies("user-1");

    const month = new Date().toISOString().slice(0, 7);
    // +300% → top escalation tier (100). Tier folds into the dedupe seed.
    expect(mockNotify).toHaveBeenCalledWith(
      expect.objectContaining({
        dedupeId: `spend_anom_hash(user-1|${month}|cat-gas|t100)`,
      }),
      expect.anything(),
    );
  });

  it("keys the dedupe on the highest band crossed (25 / 50 / 100)", async () => {
    const month = new Date().toISOString().slice(0, 7);

    // +30% → 25 tier (avg 1000, current 1300).
    primeQueries({
      agg: [{ category_id: "cat-gas", current_cents: 1300_00, prev_3mo_cents: 3000_00 }],
      cats: [{ id: "cat-gas", name: "Gas", is_income: 0, kind: "expense" }],
    });
    await detectAndNotifySpendingAnomalies("user-1");
    expect((mockNotify.mock.calls[0]![0] as { dedupeId: string }).dedupeId)
      .toBe(`spend_anom_hash(user-1|${month}|cat-gas|t25)`);

    // +70% → 50 tier (current 1700).
    jest.clearAllMocks();
    mockNarrate.mockResolvedValue("x");
    mockNotificationExists.mockResolvedValue(false);
  mockExistingNotificationIds.mockImplementation(async () => new Set<string>());
    primeQueries({
      agg: [{ category_id: "cat-gas", current_cents: 1700_00, prev_3mo_cents: 3000_00 }],
      cats: [{ id: "cat-gas", name: "Gas", is_income: 0, kind: "expense" }],
    });
    await detectAndNotifySpendingAnomalies("user-1");
    expect((mockNotify.mock.calls[0]![0] as { dedupeId: string }).dedupeId)
      .toBe(`spend_anom_hash(user-1|${month}|cat-gas|t50)`);
  });

  it("re-alerts the same month when the category crosses a higher tier", async () => {
    // notificationExists is keyed on the dedupeId, which now carries the tier.
    // The t25 row exists but the t50 row does not → a +60% reading must alert.
    const month = new Date().toISOString().slice(0, 7);
    mockExistingNotificationIds.mockImplementation(async (ids: string[]) =>
      new Set(ids.filter((id) => id === `spend_anom_hash(user-1|${month}|cat-gas|t25)`)),
    );
    primeQueries({
      // +60% → 50 tier (avg 1000, current 1600).
      agg: [{ category_id: "cat-gas", current_cents: 1600_00, prev_3mo_cents: 3000_00 }],
      cats: [{ id: "cat-gas", name: "Gas", is_income: 0, kind: "expense" }],
    });

    await detectAndNotifySpendingAnomalies("user-1");

    expect(mockNarrate).toHaveBeenCalledTimes(1);
    expect(mockNotify).toHaveBeenCalledTimes(1);
    expect((mockNotify.mock.calls[0]![0] as { dedupeId: string }).dedupeId)
      .toBe(`spend_anom_hash(user-1|${month}|cat-gas|t50)`);
    // Email idempotency signature carries the tier so it re-sends.
    expect((mockSpendingEmail.mock.calls[0]![0] as { tierSig: string }).tierSig)
      .toBe("Gast50");
  });

  it("does not fire for income categories", async () => {
    primeQueries({
      agg: [{ category_id: "cat-pay", current_cents: 9000_00, prev_3mo_cents: 3000_00 }],
      cats: [{ id: "cat-pay", name: "Paycheck", is_income: 1, kind: "income" }],
    });

    await detectAndNotifySpendingAnomalies("user-1");

    expect(mockNotify).not.toHaveBeenCalled();
    expect(mockSpendingEmail).not.toHaveBeenCalled();
  });

  it("does not fire for transfer-kind categories", async () => {
    primeQueries({
      agg: [{ category_id: "cat-xfer", current_cents: 9000_00, prev_3mo_cents: 3000_00 }],
      cats: [{ id: "cat-xfer", name: "Savings Transfer", is_income: 0, kind: "transfer" }],
    });

    await detectAndNotifySpendingAnomalies("user-1");

    expect(mockNotify).not.toHaveBeenCalled();
    expect(mockSpendingEmail).not.toHaveBeenCalled();
  });

  it("does not fire when the increase is under threshold", async () => {
    // current 1100 vs avg 1000 → +10%, below the 25% threshold.
    primeQueries({
      agg: [{ category_id: "cat-gas", current_cents: 1100_00, prev_3mo_cents: 3000_00 }],
      cats: [{ id: "cat-gas", name: "Gas", is_income: 0, kind: "expense" }],
    });

    await detectAndNotifySpendingAnomalies("user-1");

    expect(mockNotify).not.toHaveBeenCalled();
    expect(mockSpendingEmail).not.toHaveBeenCalled();
  });

  it("fans out to every household member with a per-member dedupeId", async () => {
    scopeUserIds = ["user-1", "user-2"];
    mockGetUserById.mockImplementation((id: string) =>
      Promise.resolve({ data: { user: { email: `${id}@test.com` } } }),
    );
    primeQueries({
      agg: [{ category_id: "cat-gas", current_cents: 4000_00, prev_3mo_cents: 3000_00 }],
      cats: [{ id: "cat-gas", name: "Gas", is_income: 0, kind: "expense" }],
    });

    await detectAndNotifySpendingAnomalies("user-1");

    expect(mockNotify).toHaveBeenCalledTimes(2);
    const dedupeIds = mockNotify.mock.calls.map((c) => (c[0] as { dedupeId: string }).dedupeId);
    expect(dedupeIds).toEqual([
      expect.stringContaining("user-1|"),
      expect.stringContaining("user-2|"),
    ]);
    // Each member gets the email.
    expect(mockSpendingEmail).toHaveBeenCalledTimes(2);
    const emails = mockSpendingEmail.mock.calls.map((c) => (c[0] as { email: string }).email);
    expect(emails).toEqual(["user-1@test.com", "user-2@test.com"]);
  });

  it("skips the AI narration + notify + email when already notified this month", async () => {
    // The (member, month, category) row already exists — re-sync in the same
    // month must not pay for a Workers AI call only to discard the result.
    mockExistingNotificationIds.mockImplementation(async (ids: string[]) => new Set(ids));
    primeQueries({
      agg: [{ category_id: "cat-gas", current_cents: 4000_00, prev_3mo_cents: 3000_00 }],
      cats: [{ id: "cat-gas", name: "Gas", is_income: 0, kind: "expense" }],
    });

    await detectAndNotifySpendingAnomalies("user-1");

    expect(mockNarrate).not.toHaveBeenCalled();
    expect(mockNotify).not.toHaveBeenCalled();
    expect(mockSpendingEmail).not.toHaveBeenCalled();
  });

  it("narrates once and notifies only the member who hasn't been notified yet", async () => {
    scopeUserIds = ["user-1", "user-2"];
    mockGetUserById.mockImplementation((id: string) =>
      Promise.resolve({ data: { user: { email: `${id}@test.com` } } }),
    );
    // user-1 already has it this month; user-2 does not. Dedupe ids embed the
    // member id, so filter on that.
    mockExistingNotificationIds.mockImplementation(async (ids: string[]) =>
      new Set(ids.filter((id) => id.includes("user-1"))),
    );
    primeQueries({
      agg: [{ category_id: "cat-gas", current_cents: 4000_00, prev_3mo_cents: 3000_00 }],
      cats: [{ id: "cat-gas", name: "Gas", is_income: 0, kind: "expense" }],
    });

    await detectAndNotifySpendingAnomalies("user-1");

    // AI ran exactly once (shared body), notify only for the pending member.
    expect(mockNarrate).toHaveBeenCalledTimes(1);
    expect(mockNotify).toHaveBeenCalledTimes(1);
    expect((mockNotify.mock.calls[0]![0] as { userId: string }).userId).toBe("user-2");
  });

  it("swallows a DB error without throwing", async () => {
    env.DB_LEDGER._stmt.all.mockRejectedValueOnce(new Error("d1 down"));
    await expect(detectAndNotifySpendingAnomalies("user-1")).resolves.toBeUndefined();
    expect(mockNotify).not.toHaveBeenCalled();
  });
});
