/**
 * Tests for lib/ai/note-summary.ts — generateNoteSummary
 *
 * Contracts:
 *   - Returns the trimmed AI response text
 *   - Empty / whitespace note → null, no AI call
 *   - Empty AI response → null
 *   - AI.run throws → null (never throws)
 *   - Daily AI budget exhausted → null, no AI call
 */

import { generateNoteSummary } from "@/lib/ai/note-summary";
import { createMockEnv } from "../../../__mocks__/cfEnvMock";

const env = createMockEnv();

const NOTE = "Client wants to build a $1,000 emergency fund. Anxious about credit card balance. Agreed to bring statements next session.";

beforeEach(() => {
  jest.clearAllMocks();
  env.KV_CACHE.put.mockResolvedValue(undefined);
  env.AI.run.mockResolvedValue({ response: "  We worked on the emergency fund plan.  " });
  // Budget not exhausted by default. The GLOBAL AI-call breaker's counter
  // moved off KV onto the D1 ops_counters table (perf audit 2026-07-10,
  // lib/ops-counters.ts) — DB_CORE._stmt.first backs readOpsCounter's
  // `SELECT count FROM ops_counters WHERE counter_key = ?`.
  env.DB_CORE._stmt.first.mockResolvedValue({ count: 0 });
});

describe("generateNoteSummary", () => {
  it("returns the trimmed AI response", async () => {
    const result = await generateNoteSummary(NOTE, env as never);
    expect(result).toBe("We worked on the emergency fund plan.");
    expect(env.AI.run).toHaveBeenCalledTimes(1);
  });

  it("passes the note text to the model prompt", async () => {
    await generateNoteSummary(NOTE, env as never);
    const [, input] = (env.AI.run as jest.Mock).mock.calls[0];
    expect(input.messages[0].content).toContain("emergency fund");
    expect(input.max_tokens).toBe(200);
  });

  it("returns null for an empty note without calling AI", async () => {
    expect(await generateNoteSummary("   ", env as never)).toBeNull();
    expect(env.AI.run).not.toHaveBeenCalled();
  });

  it("returns null when the AI response is empty", async () => {
    env.AI.run.mockResolvedValue({ response: "" });
    expect(await generateNoteSummary(NOTE, env as never)).toBeNull();
  });

  it("returns null (never throws) when AI.run rejects", async () => {
    env.AI.run.mockRejectedValue(new Error("Workers AI unavailable"));
    await expect(generateNoteSummary(NOTE, env as never)).resolves.toBeNull();
  });

  it("returns null without an AI call when the daily budget is exhausted", async () => {
    env.DB_CORE._stmt.first.mockResolvedValue({ count: 999999999 });
    expect(await generateNoteSummary(NOTE, env as never)).toBeNull();
    expect(env.AI.run).not.toHaveBeenCalled();
  });
});
