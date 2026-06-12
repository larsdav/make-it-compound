/**
 * Tests for lib/coach/onboarding.ts — post-approval checklist state machine
 * (Gap 10). The fire-and-forget invariants matter most: marking a step must
 * never throw into the calling write path, and legacy coaches (no row) are
 * backfilled as completed so the checklist never appears retroactively.
 */

import { createMockEnv } from "../../../__mocks__/cfEnvMock";

const env = createMockEnv();

jest.mock("@/lib/cf-context", () => ({
  getEnv:      () => env,
  getEnvAsync: () => Promise.resolve(env),
}));

import {
  ensureCoachOnboardingProgress,
  getCoachOnboardingChecklistState,
  getCoachOnboardingProgress,
  markCoachOnboardingStep,
  dismissCoachOnboarding,
} from "@/lib/coach/onboarding";

type Call = { sql: string; bindings: unknown[] };
let coreCalls: Call[] = [];

type ProgressRow = {
  step_methodology_set: number;
  step_custom_template_created: number;
  step_first_client_invited: number;
  step_first_session_note: number;
  completed_at: string | null;
};

let progressRow: ProgressRow | null = null;
let settingsRow: { default_budget_method: string } | null = null;
let profileRow: { preferred_budget_method: string | null } | null = null;

function freshProgress(overrides: Partial<ProgressRow> = {}): ProgressRow {
  return {
    step_methodology_set: 0,
    step_custom_template_created: 0,
    step_first_client_invited: 0,
    step_first_session_note: 0,
    completed_at: null,
    ...overrides,
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  coreCalls = [];
  progressRow = null;
  settingsRow = null;
  profileRow = null;

  const stmt = env.DB_CORE._stmt;
  let lastCall: Call = { sql: "", bindings: [] };
  env.DB_CORE.prepare.mockImplementation((sql: string) => {
    lastCall = { sql, bindings: [] };
    coreCalls.push(lastCall);
    return stmt;
  });
  stmt.bind.mockImplementation((...args: unknown[]) => {
    lastCall.bindings = args;
    return stmt;
  });
  stmt.first.mockImplementation(async () => {
    if (lastCall.sql.includes("FROM coach_onboarding_progress")) return progressRow;
    if (lastCall.sql.includes("FROM coach_settings")) return settingsRow;
    if (lastCall.sql.includes("FROM coach_profiles")) return profileRow;
    return null;
  });
  stmt.run.mockResolvedValue({ success: true, meta: { changes: 1 } });
});

describe("getCoachOnboardingProgress", () => {
  it("returns null when no row exists", async () => {
    expect(await getCoachOnboardingProgress("coach-1")).toBeNull();
  });

  it("maps the 0/1 columns to booleans", async () => {
    progressRow = freshProgress({ step_methodology_set: 1, step_first_client_invited: 1 });
    const p = await getCoachOnboardingProgress("coach-1");
    expect(p).toEqual({
      stepMethodologySet: true,
      stepCustomTemplateCreated: false,
      stepFirstClientInvited: true,
      stepFirstSessionNote: false,
      completedAt: null,
    });
  });
});

describe("ensureCoachOnboardingProgress", () => {
  it("inserts with ON CONFLICT DO NOTHING (idempotent)", async () => {
    await ensureCoachOnboardingProgress("coach-1");
    const insert = coreCalls.find((c) => c.sql.includes("INSERT INTO coach_onboarding_progress"));
    expect(insert).toBeDefined();
    expect(insert!.sql).toContain("ON CONFLICT(coach_id) DO NOTHING");
    expect(insert!.bindings[1]).toBe("coach-1");
    expect(insert!.bindings[2]).toBeNull();
  });

  it("supports a completedAt backfill for legacy coaches", async () => {
    await ensureCoachOnboardingProgress("coach-1", { completedAt: "2026-06-11T00:00:00Z" });
    const insert = coreCalls.find((c) => c.sql.includes("INSERT INTO coach_onboarding_progress"));
    expect(insert!.bindings[2]).toBe("2026-06-11T00:00:00Z");
  });

  it("swallows DB errors — must never break approval", async () => {
    env.DB_CORE._stmt.run.mockRejectedValueOnce(new Error("no such table"));
    await expect(ensureCoachOnboardingProgress("coach-1")).resolves.toBeUndefined();
  });
});

describe("markCoachOnboardingStep", () => {
  it("flips only the requested step and guards on = 0", async () => {
    await markCoachOnboardingStep("coach-1", "first_client_invited");
    const update = coreCalls.find((c) => c.sql.includes("UPDATE coach_onboarding_progress"));
    expect(update).toBeDefined();
    expect(update!.sql).toContain("step_first_client_invited = 1");
    expect(update!.sql).toContain("step_first_client_invited = 0");
    expect(update!.bindings).toEqual(["coach-1"]);
  });

  it("swallows DB errors — must never break the triggering action", async () => {
    env.DB_CORE._stmt.run.mockRejectedValueOnce(new Error("boom"));
    await expect(markCoachOnboardingStep("coach-1", "first_session_note")).resolves.toBeUndefined();
  });
});

describe("getCoachOnboardingChecklistState", () => {
  it("backfills a completed row and returns null for legacy coaches (no row)", async () => {
    progressRow = null;
    const state = await getCoachOnboardingChecklistState("coach-legacy");
    expect(state).toBeNull();
    const insert = coreCalls.find((c) => c.sql.includes("INSERT INTO coach_onboarding_progress"));
    expect(insert).toBeDefined();
    expect(typeof insert!.bindings[2]).toBe("string"); // completed_at = now
  });

  it("returns null once completed/dismissed", async () => {
    progressRow = freshProgress({ completed_at: "2026-06-11T00:00:00Z" });
    expect(await getCoachOnboardingChecklistState("coach-1")).toBeNull();
  });

  it("custom step is NOT applicable for a plan_ahead coach, and allDone ignores it", async () => {
    progressRow = freshProgress({
      step_methodology_set: 1,
      step_first_client_invited: 1,
      step_first_session_note: 1,
    });
    settingsRow = { default_budget_method: "plan_ahead" };
    profileRow = { preferred_budget_method: null };
    const state = await getCoachOnboardingChecklistState("coach-1");
    expect(state).not.toBeNull();
    expect(state!.customStepApplicable).toBe(false);
    expect(state!.allDone).toBe(true);
  });

  it("custom step applies when the application preference was custom (default still plan_ahead)", async () => {
    progressRow = freshProgress({
      step_methodology_set: 1,
      step_first_client_invited: 1,
      step_first_session_note: 1,
    });
    settingsRow = { default_budget_method: "plan_ahead" };
    profileRow = { preferred_budget_method: "custom" };
    const state = await getCoachOnboardingChecklistState("coach-1");
    expect(state!.customStepApplicable).toBe(true);
    expect(state!.allDone).toBe(false); // template not created yet
  });

  it("custom step applies when the saved default is custom", async () => {
    progressRow = freshProgress({ step_custom_template_created: 1 });
    settingsRow = { default_budget_method: "custom" };
    profileRow = { preferred_budget_method: null };
    const state = await getCoachOnboardingChecklistState("coach-1");
    expect(state!.customStepApplicable).toBe(true);
    expect(state!.allDone).toBe(false); // other steps outstanding
  });
});

describe("dismissCoachOnboarding", () => {
  it("sets completed_at only when still null (idempotent)", async () => {
    await dismissCoachOnboarding("coach-1");
    const update = coreCalls.find((c) => c.sql.includes("SET completed_at"));
    expect(update).toBeDefined();
    expect(update!.sql).toContain("completed_at IS NULL");
    expect(update!.bindings).toEqual(["coach-1"]);
  });
});
