/**
 * Tests for lib/ai/health-narrative.ts — the lazy Budget Health Score
 * narrative generator.
 *
 * The load-bearing behavior here is the SELF-CONTAINED AI opt-out check
 * (AI-3): the one caller (/api/health-score/latest) gates too, but every
 * summary entry point must refuse to put an opted-out user's budget-derived
 * data through a model on its own, so a future caller can't bypass the gate.
 */

import { createMockEnv } from "../../../__mocks__/cfEnvMock";
import type { CompoundEnv } from "@/lib/db/env";

const env = createMockEnv();
const cenv = env as unknown as CompoundEnv;

const mockIsAiOptedOut = jest.fn(async (_userId: string, _env: unknown) => false);
jest.mock("@/lib/ai/opt-out", () => ({
  isAiOptedOut: (...args: unknown[]) => mockIsAiOptedOut(...(args as [string, unknown])),
}));

jest.mock("@/lib/ai/gateway", () => ({
  aiRunGatewayOpts: () => ({}),
}));

// withAiBudget: pass-through to the model call (the budget guard has its own
// tests); the fallback thunk is exercised via the AI-failure case instead.
jest.mock("@/lib/ai/budget", () => ({
  withAiBudget: (
    _env: unknown,
    _surface: string,
    fn: () => Promise<unknown>,
    _fallback: () => unknown,
  ) => fn(),
}));

import { generateHealthNarrative } from "@/lib/ai/health-narrative";
import { fallbackNarrative, type ScoreComponents } from "@/lib/health-score";

const components: ScoreComponents = {
  spendingVsBudget:    20,
  savingsRate:         15,
  categoryConsistency: 10,
  engagement:          5,
};

beforeEach(() => {
  jest.clearAllMocks();
  mockIsAiOptedOut.mockResolvedValue(false);
  env.AI.run.mockResolvedValue({ response: "You had a great week!" });
});

describe("generateHealthNarrative", () => {
  it("generates the AI narrative for a not-opted-out user", async () => {
    const text = await generateHealthNarrative(cenv, "user-1", 80, components);
    expect(text).toBe("You had a great week!");
    expect(mockIsAiOptedOut).toHaveBeenCalledWith("user-1", env);
    expect(env.AI.run).toHaveBeenCalledTimes(1);
  });

  it("serves the deterministic fallback WITHOUT any model call when the user opted out (AI-3)", async () => {
    mockIsAiOptedOut.mockResolvedValue(true);
    const text = await generateHealthNarrative(cenv, "user-1", 80, components);
    expect(text).toBe(fallbackNarrative(80));
    expect(env.AI.run).not.toHaveBeenCalled();
  });

  it("falls back deterministically when the AI call fails (never throws)", async () => {
    env.AI.run.mockRejectedValueOnce(new Error("model down"));
    const text = await generateHealthNarrative(cenv, "user-1", 42, components);
    expect(text).toBe(fallbackNarrative(42));
  });

  it("falls back when the model returns an empty response", async () => {
    env.AI.run.mockResolvedValueOnce({ response: "   " });
    const text = await generateHealthNarrative(cenv, "user-1", 60, components);
    expect(text).toBe(fallbackNarrative(60));
  });
});
