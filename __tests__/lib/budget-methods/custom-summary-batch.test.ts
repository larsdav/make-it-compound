/**
 * buildCustomMonthSummariesForClients — the batched coach-roster form of
 * buildCustomMonthSummary (2026-07-10 perf fix, coach-summary.ts item 2).
 *
 * Two owners share the SAME coach template (the common case — a template
 * builder feeds many clients), proving the de-duplicated
 * `custom_method_buckets WHERE template_id IN (...)` read resolves BOTH
 * owners' live buckets from one query. One owner has a personalized target
 * override on a bucket the other doesn't, proving `custom_method_bucket_
 * targets` batching keeps each owner's personalization scoped to them.
 *
 * Core assertion: batching produces IDENTICAL per-owner CustomMonthSummary
 * output to calling the single-client buildCustomMonthSummary for each owner
 * against the same starting state.
 */

import type { CompoundEnv } from "@/lib/db/env";
import {
  buildCustomMonthSummary,
  buildCustomMonthSummariesForClients,
} from "@/lib/budget-methods/custom/summary";
import { dbGetBudgetSetup, type BudgetSetupRow } from "@/lib/budget-methods/setup";

jest.mock("@/lib/household", () => ({
  getHouseholdReadScope: jest.fn((userId: string) =>
    Promise.resolve({ userIds: [userId], isShared: false, ownerId: null, householdId: null }),
  ),
}));
jest.mock("@/lib/categories/system", () => ({
  ...jest.requireActual("@/lib/categories/system"),
  getCashflowExcludedCategoryIdsForUsers: jest.fn().mockResolvedValue([]),
}));
// The batched builder takes its setup rows as an argument (setupByUser,
// already resolved by the coach-summary.ts caller); the single-client
// builder resolves its own via dbGetBudgetSetup. Mock that one lookup so
// both paths read from the SAME fixture map — this test is about the
// custom-specific batching (client setup / targets / live buckets / spend),
// not dbGetBudgetSetup's own income-overlay plumbing (covered elsewhere).
jest.mock("@/lib/budget-methods/setup", () => ({
  ...jest.requireActual("@/lib/budget-methods/setup"),
  dbGetBudgetSetup: jest.fn(),
}));

const OWNER_A = "00000000-0000-0000-0000-00000000000a";
const OWNER_B = "00000000-0000-0000-0000-00000000000b";
const TEMPLATE_ID = "11111111-1111-1111-1111-111111111111";
const BUCKET_1 = "22222222-2222-2222-2222-222222222222"; // fixed_amount target 50_000
const BUCKET_2 = "33333333-3333-3333-3333-333333333333"; // untargeted

const MONTH_START = "2026-07-01";

function customSetupRow(userId: string): BudgetSetupRow {
  return {
    id: `setup-${userId}`,
    userId,
    budgetMethod: "custom",
    setupVersion: 1,
    monthlyIncomeCents: 400_000,
    incomeSource: "setup",
    methodData: { daytoday_budget_cents: 0, fixed_total_cents: 0, sinking_total_cents: 0 },
    zeroBasedData: { category_count: 0, income_assigned_cents: 0 },
    fiftyThirtyTwentyData: { needs_target_pct: 50, wants_target_pct: 30, savings_target_pct: 20 },
    customData: { template_id: TEMPLATE_ID, bucket_count: 2 },
    payYourselfFirstData: { savings_target_type: "percentage", savings_target_value: 0, savings_target_cents: 0, available_to_spend_cents: 0 , savings_target_basis: "take_home" as const},
    envelopeData: { envelope_count: 0, funded_total_cents: 0, unfunded_income_cents: 0 },
    completedAt: "2026-06-01T00:00:00.000Z",
    createdAt: "2026-06-01T00:00:00.000Z",
    updatedAt: "2026-06-01T00:00:00.000Z",
  };
}

function snapshotJson(): string {
  return JSON.stringify({
    template_id: TEMPLATE_ID,
    name: "Coach Framework",
    description: null,
    snapshot_at: "2026-06-01T00:00:00.000Z",
    buckets: [
      {
        id: BUCKET_1, name: "Housing", description: null, target_type: "fixed_amount",
        target_value: 50_000, example_transactions: [], color_ramp: "teal", sort_order: 0,
        archived: false, origin: "template",
      },
      {
        id: BUCKET_2, name: "Fun", description: null, target_type: "untargeted",
        target_value: null, example_transactions: [], color_ramp: "gold", sort_order: 1,
        archived: false, origin: "template",
      },
    ],
  });
}

interface ClientSetupRow { user_id: string; template_id: string; template_snapshot: string }
interface TargetRow { user_id: string; bucket_id: string; target_value_cents: number }
interface MappingRow { user_id: string; transaction_id: string; bucket_id: string }
interface TxnRow { id: string; user_id: string; amount_cents: number; date: string }

function fixtures() {
  const clientSetups: ClientSetupRow[] = [
    { user_id: OWNER_A, template_id: TEMPLATE_ID, template_snapshot: snapshotJson() },
    { user_id: OWNER_B, template_id: TEMPLATE_ID, template_snapshot: snapshotJson() },
  ];
  // OWNER_B personalizes BUCKET_1's target up to 60_000; OWNER_A has none
  // (falls back to the coach's live 50_000 fixed target).
  const targets: TargetRow[] = [
    { user_id: OWNER_B, bucket_id: BUCKET_1, target_value_cents: 60_000 },
  ];
  const mappings: MappingRow[] = [
    { user_id: OWNER_A, transaction_id: "txn-a-housing", bucket_id: BUCKET_1 },
    { user_id: OWNER_B, transaction_id: "txn-b-housing", bucket_id: BUCKET_1 },
  ];
  const txns: TxnRow[] = [
    { id: "txn-a-housing", user_id: OWNER_A, amount_cents: 20_000, date: "2026-07-05" }, // under both targets
    { id: "txn-b-housing", user_id: OWNER_B, amount_cents: 70_000, date: "2026-07-05" }, // over OWNER_B's 60_000×1.05
  ];
  return { clientSetups, targets, mappings, txns };
}

function fakeEnv(): CompoundEnv {
  const { clientSetups, targets, mappings, txns } = fixtures();
  const core = {
    prepare(sql: string) {
      return {
        bind(...args: unknown[]) {
          return {
            async all() {
              if (sql.includes("FROM custom_method_client_setup")) {
                const userIds = args as string[];
                const results = clientSetups.filter((c) => userIds.includes(c.user_id));
                return { results: results.map((c) => ({ id: `cs-${c.user_id}`, user_id: c.user_id, template_id: c.template_id, template_snapshot: c.template_snapshot, updated_at: "2026-06-01T00:00:00.000Z" })) };
              }
              if (sql.includes("FROM custom_method_bucket_targets")) {
                const userIds = args as string[];
                const results = targets.filter((t) => userIds.includes(t.user_id));
                return { results };
              }
              if (sql.includes("FROM custom_method_buckets")) {
                const templateIds = args as string[];
                if (!templateIds.includes(TEMPLATE_ID)) return { results: [] };
                return {
                  results: [
                    { id: BUCKET_1, template_id: TEMPLATE_ID, name: "Housing", description: null, target_type: "fixed_amount", target_value: 50_000, example_transactions: "[]", color_ramp: "teal", sort_order: 0, is_archived: 0 },
                    { id: BUCKET_2, template_id: TEMPLATE_ID, name: "Fun", description: null, target_type: "untargeted", target_value: null, example_transactions: "[]", color_ramp: "gold", sort_order: 1, is_archived: 0 },
                  ],
                };
              }
              if (sql.includes("FROM custom_method_mappings")) {
                // Both single-client (WHERE user_id IN (...)) and batched
                // (... AND transaction_id IN (...)) shapes start with the
                // user-id list; filter defensively on both fields.
                const results = mappings.filter((m) => (args as string[]).includes(m.user_id));
                return { results: results.map((m) => ({ user_id: m.user_id, transaction_id: m.transaction_id, bucket_id: m.bucket_id, source: "manual" })) };
              }
              return { results: [] };
            },
            async first() {
              if (sql.includes("FROM custom_method_client_setup")) {
                // dbGetCustomClientSetup (single-client path) — WHERE user_id = ?.
                const [userId] = args as [string];
                const c = clientSetups.find((cs) => cs.user_id === userId);
                return c ? { id: `cs-${c.user_id}`, user_id: c.user_id, template_id: c.template_id, template_snapshot: c.template_snapshot, updated_at: "2026-06-01T00:00:00.000Z" } : null;
              }
              return null;
            },
          };
        },
      };
    },
  };
  const ledgerDb = {
    prepare(sql: string) {
      return {
        bind(...args: unknown[]) {
          return {
            async all() {
              if (sql.includes("FROM transactions")) {
                const monthStart = args.at(-1) as string;
                const userIds = args.slice(0, -1) as string[];
                const results = txns.filter((t) => userIds.includes(t.user_id) && t.date >= monthStart);
                return { results: results.map((t) => ({ id: t.id, user_id: t.user_id, merchant: "test", amount_cents: t.amount_cents, date: t.date })) };
              }
              return { results: [] };
            },
          };
        },
      };
    },
  };
  return { DB_CORE: core, DB_LEDGER: ledgerDb } as unknown as CompoundEnv;
}

describe("buildCustomMonthSummariesForClients — matches the single-client builder", () => {
  it("resolves shared-template buckets + per-owner personalized targets identically to buildCustomMonthSummary", async () => {
    const ownerIds = [OWNER_A, OWNER_B];
    const setupByUser = new Map(ownerIds.map((uid) => [uid, customSetupRow(uid)]));
    const householdOf = (uid: string): string[] => [uid];
    jest.mocked(dbGetBudgetSetup).mockImplementation(async (_db, userId) => setupByUser.get(userId) ?? null);

    const batchedEnv = fakeEnv();
    const batched = await buildCustomMonthSummariesForClients(batchedEnv, ownerIds, MONTH_START, setupByUser, householdOf);

    for (const uid of ownerIds) {
      const singleEnv = fakeEnv();
      const single = await buildCustomMonthSummary(singleEnv, uid, MONTH_START);
      expect(batched.get(uid)).toEqual(single);
    }

    // OWNER_A: no personalized target → falls back to the coach's live
    // fixed 50_000; 20_000 actual is well under target.
    const a = batched.get(OWNER_A)!;
    const aHousing = a.buckets.find((b) => b.bucket.id === BUCKET_1)!;
    expect(aHousing.targetCents).toBe(50_000);
    expect(aHousing.actualCents).toBe(20_000);
    expect(a.bucketsOverTarget).toBe(0);

    // OWNER_B: personalized target 60_000; 70_000 actual > 60_000×1.05.
    const b = batched.get(OWNER_B)!;
    const bHousing = b.buckets.find((bk) => bk.bucket.id === BUCKET_1)!;
    expect(bHousing.targetCents).toBe(60_000);
    expect(bHousing.actualCents).toBe(70_000);
    expect(b.bucketsOverTarget).toBe(1);
  });

  it("returns null for an owner whose custom_method_client_setup row is missing (setup exists but onboarding incomplete)", async () => {
    const INCOMPLETE = "00000000-0000-0000-0000-0000000000ff";
    const setupByUser = new Map([[INCOMPLETE, customSetupRow(INCOMPLETE)]]);
    const env = fakeEnv(); // fixtures have no client-setup row for INCOMPLETE
    const out = await buildCustomMonthSummariesForClients(env, [INCOMPLETE], MONTH_START, setupByUser, (uid) => [uid]);
    expect(out.get(INCOMPLETE)).toBeNull();
  });
});
