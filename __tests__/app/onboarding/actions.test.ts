/**
 * Tests for the onboarding server actions against D1.
 */

import { createMockEnv } from "../../../__mocks__/cfEnvMock";

const env = createMockEnv();

jest.mock("@/lib/cf-context", () => ({
  getEnv:      () => env,
  getEnvAsync: () => Promise.resolve(env),
}));

let user: { id: string } | null = { id: "user-1" };
jest.mock("@/lib/auth/server", () => ({
  createClient: async () => ({
    auth: { getUser: jest.fn(async () => ({ data: { user }, error: null })) },
  }),
}));

jest.mock("@/lib/email", () => ({
  sendWelcomeEmail: jest.fn(async () => undefined),
}));
jest.mock("@/lib/notifications", () => ({
  notify: jest.fn(async () => null),
}));

const mockRedirect = jest.fn((url: string) => { throw new Error(`REDIRECT:${url}`); });
jest.mock("next/navigation", () => ({ redirect: (url: string) => mockRedirect(url) }));

jest.mock("next/cache", () => ({ revalidatePath: jest.fn() }));

jest.mock("next/headers", () => ({
  cookies: async () => ({ set: jest.fn() }),
}));

const mockAudit = jest.fn();
jest.mock("@/lib/audit", () => ({ auditAction: (...args: unknown[]) => mockAudit(...args) }));

// Sprint 2: completeOnboarding's destination is method-aware. Mocked so each
// test controls the resolved method instead of stubbing three D1 reads.
let resolvedMethod: {
  method: string | null;
  source: string;
  allowClientChoice: boolean;
  coachDefault: string | null;
  setupComplete: boolean;
} = { method: null, source: "none", allowClientChoice: true, coachDefault: null, setupComplete: false };
jest.mock("@/lib/budget-methods/resolve", () => ({
  resolveClientBudgetMethodDetailed: jest.fn(async () => resolvedMethod),
}));

type ProfileRow = {
  onboarding_step: number;
  onboarding_completed_at: string | null;
  terms_accepted_at?: string | null;
} | null;
let profileRow: ProfileRow = { onboarding_step: 0, onboarding_completed_at: null };

type Call = { sql: string; bindings: unknown[] };
let calls: Call[] = [];

beforeEach(() => {
  jest.clearAllMocks();
  user = { id: "user-1" };
  profileRow = { onboarding_step: 0, onboarding_completed_at: null };
  calls = [];

  const stmt = env.DB_CORE._stmt;
  let lastCall: Call = { sql: "", bindings: [] };
  env.DB_CORE.prepare.mockImplementation((sql: string) => {
    lastCall = { sql, bindings: [] };
    return stmt;
  });
  stmt.bind.mockImplementation((...args: unknown[]) => {
    lastCall.bindings = args;
    calls.push(lastCall);
    return stmt;
  });
  stmt.first.mockImplementation(async () => profileRow);
  stmt.run.mockResolvedValue({ success: true, meta: { changes: 1 } });
});

import { setOnboardingStep, completeOnboarding, acceptOnboardingTerms } from "@/app/(app)/app/onboarding/actions";

function updateCall() {
  return calls.find((c) => c.sql.includes("UPDATE profiles"));
}

describe("setOnboardingStep", () => {
  it("rejects invalid step numbers", async () => {
    const r = await setOnboardingStep({ step: 999 });
    expect(r.error).toBeDefined();
  });

  it("rejects negative step numbers", async () => {
    const r = await setOnboardingStep({ step: -1 });
    expect(r.error).toBeDefined();
  });

  it("persists a forward step transition and audits it", async () => {
    profileRow = { onboarding_step: 1, onboarding_completed_at: null };
    const r = await setOnboardingStep({ step: 2 });
    expect(r.error).toBeUndefined();
    expect(updateCall()).toBeDefined();
    expect(updateCall()!.bindings[0]).toBe(2);
    expect(mockAudit).toHaveBeenCalledWith(expect.objectContaining({
      action: "onboarding.step_advanced",
      metadata: { from: 1, to: 2 },
    }));
  });

  it("is a no-op when the requested step matches current (and not completed)", async () => {
    profileRow = { onboarding_step: 2, onboarding_completed_at: null };
    const r = await setOnboardingStep({ step: 2 });
    expect(r.error).toBeUndefined();
    expect(updateCall()).toBeUndefined();
    expect(mockAudit).not.toHaveBeenCalled();
  });

  it("allows backward navigation but does not audit it", async () => {
    profileRow = { onboarding_step: 3, onboarding_completed_at: null };
    await setOnboardingStep({ step: 1 });
    expect(updateCall()!.bindings[0]).toBe(1);
    expect(mockAudit).not.toHaveBeenCalled();
  });
});

describe("completeOnboarding", () => {
  it("stamps onboarding_completed_at, audits completion, and redirects to /app when budget setup is done", async () => {
    // terms_accepted_at is set (recorded at step 0) — the completion gate passes.
    profileRow = { onboarding_step: 4, onboarding_completed_at: null, terms_accepted_at: "2026-01-01T00:00:00Z" };
    resolvedMethod = { method: "plan_ahead", source: "own_setup", allowClientChoice: true, coachDefault: null, setupComplete: true };
    // completeOnboarding ends with redirect(...); next/navigation's redirect
    // is mocked to throw "REDIRECT:<url>" so we can observe both the side
    // effects (DB update + audit) AND the redirect.
    await expect(completeOnboarding()).rejects.toThrow("REDIRECT:/app");
    const upd = updateCall()!;
    expect(upd.sql).toMatch(/onboarding_completed_at/);
    expect(mockAudit).toHaveBeenCalledWith(expect.objectContaining({ action: "onboarding.completed" }));
    expect(mockRedirect).toHaveBeenCalledWith("/app");
  });

  it("redirects to the method picker when no budget method resolves (direct signup)", async () => {
    profileRow = { onboarding_step: 4, onboarding_completed_at: null, terms_accepted_at: "2026-01-01T00:00:00Z" };
    resolvedMethod = { method: null, source: "none", allowClientChoice: true, coachDefault: null, setupComplete: false };
    await expect(completeOnboarding()).rejects.toThrow("REDIRECT:/app/onboarding/method");
  });

  it("redirects straight into the resolved method's setup flow (coach-assigned)", async () => {
    profileRow = { onboarding_step: 4, onboarding_completed_at: null, terms_accepted_at: "2026-01-01T00:00:00Z" };
    resolvedMethod = { method: "zero_based", source: "coach_default", allowClientChoice: false, coachDefault: "zero_based", setupComplete: false };
    await expect(completeOnboarding()).rejects.toThrow("REDIRECT:/app/onboarding/zero-based");
  });

  it("refuses to complete when acceptance was never recorded (no terms_accepted_at)", async () => {
    profileRow = { onboarding_step: 4, onboarding_completed_at: null, terms_accepted_at: null };
    const r = await completeOnboarding();
    expect(r.error).toMatch(/Terms/);
    expect(updateCall()).toBeUndefined();
    expect(mockRedirect).not.toHaveBeenCalled();
  });

  it("is idempotent — re-running returns without redirect or update", async () => {
    profileRow = { onboarding_step: 4, onboarding_completed_at: "2026-01-01T00:00:00Z", terms_accepted_at: "2026-01-01T00:00:00Z" };
    await completeOnboarding();
    expect(updateCall()).toBeUndefined();
    expect(mockAudit).not.toHaveBeenCalled();
    expect(mockRedirect).not.toHaveBeenCalled();
  });
});

describe("acceptOnboardingTerms", () => {
  it("rejects when accepted is not true — writes nothing", async () => {
    const r = await acceptOnboardingTerms({ accepted: false });
    expect(r.error).toMatch(/Terms/);
    expect(updateCall()).toBeUndefined();
    expect(mockAudit).not.toHaveBeenCalled();
  });

  it("stamps the acceptance columns and audits terms + privacy", async () => {
    profileRow = { onboarding_step: 0, onboarding_completed_at: null, terms_accepted_at: null };
    const r = await acceptOnboardingTerms({ accepted: true });
    expect(r.error).toBeUndefined();
    const upd = updateCall()!;
    expect(upd.sql).toMatch(/terms_accepted_at/);
    expect(upd.sql).toMatch(/privacy_accepted_at/);
    expect(mockAudit).toHaveBeenCalledWith(expect.objectContaining({ action: "legal.terms_accepted" }));
    expect(mockAudit).toHaveBeenCalledWith(expect.objectContaining({ action: "legal.privacy_accepted" }));
  });
});
