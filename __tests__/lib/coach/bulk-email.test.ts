/**
 * Tests for lib/coach/bulk-email.ts. Focus: AI fallback (the literal
 * template wins when the model returns junk) and {{name}} substitution.
 */

import { mockAI } from "../../../__mocks__/cfEnvMock";

// Mock email + admin client modules so the unit test stays pure.
jest.mock("@/lib/email", () => ({
  trackedSend: jest.fn().mockResolvedValue(undefined),
  htmlToText:  (s: string) => s,
}));
jest.mock("@/lib/auth/admin", () => ({
  createAdminClient: () => ({
    auth: { admin: { getUserById: jest.fn().mockResolvedValue({ data: { user: { email: "u@test.com" } } }) } },
  }),
}));

import { preparePerRecipient } from "@/lib/coach/bulk-email";
import type { Ai } from "@cloudflare/workers-types";

const baseMember = { clientId: "u-1", fullName: "Pat Smith", signal: "Inactive 14d" };

describe("preparePerRecipient — personalize=false", () => {
  it("substitutes {{name}} verbatim and skips the AI call", async () => {
    const ai = mockAI();
    const out = await preparePerRecipient(
      baseMember, "Coach C", "Hi {{ name }}, checking in", ai as unknown as Ai, false,
    );
    expect(out.greeting).toBe("Hey Pat");
    expect(out.body).toBe("Hi Pat, checking in");
    expect(ai.run).not.toHaveBeenCalled();
  });
});

describe("preparePerRecipient — personalize=true", () => {
  it("uses AI output when it's a non-trivial string", async () => {
    const ai = mockAI();
    ai.run.mockResolvedValueOnce({ response: "A warm two-paragraph rewrite goes here. Talk soon." });
    const out = await preparePerRecipient(
      baseMember, "Coach C", "Hi {{name}}", ai as unknown as Ai, true,
    );
    expect(out.body).toMatch(/warm two-paragraph/);
  });

  it("falls back to the literal template when AI returns empty", async () => {
    const ai = mockAI();
    ai.run.mockResolvedValueOnce({ response: "" });
    const out = await preparePerRecipient(
      baseMember, "Coach C", "Hi {{name}}, checking in", ai as unknown as Ai, true,
    );
    expect(out.body).toBe("Hi Pat, checking in");
  });

  it("falls back when AI throws", async () => {
    const ai = mockAI();
    ai.run.mockRejectedValueOnce(new Error("model down"));
    const out = await preparePerRecipient(
      baseMember, "Coach C", "Hi {{name}}", ai as unknown as Ai, true,
    );
    expect(out.body).toBe("Hi Pat");
  });

  it("falls back when AI returns nonsense too short to be a real rewrite", async () => {
    const ai = mockAI();
    ai.run.mockResolvedValueOnce({ response: "OK" });
    const out = await preparePerRecipient(
      baseMember, "Coach C", "Long enough template here", ai as unknown as Ai, true,
    );
    expect(out.body).toBe("Long enough template here");
  });
});

describe("preparePerRecipient — name handling", () => {
  it("falls back to 'there' when fullName is missing", async () => {
    const ai = mockAI();
    const out = await preparePerRecipient(
      { clientId: "u", fullName: null, signal: "x" }, "Coach C",
      "Hi {{name}}", ai as unknown as Ai, false,
    );
    expect(out.greeting).toBe("Hey there");
  });

  it("uses the first name only", async () => {
    const ai = mockAI();
    const out = await preparePerRecipient(
      { clientId: "u", fullName: "Pat Jamie Smith", signal: "x" }, "Coach C",
      "Hi {{name}}", ai as unknown as Ai, false,
    );
    expect(out.greeting).toBe("Hey Pat");
  });
});
