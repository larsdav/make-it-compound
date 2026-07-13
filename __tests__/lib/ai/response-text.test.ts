/**
 * Tests for lib/ai/response-text.ts — aiResponseText() normalizes the
 * Workers AI `response` field, which the runtime pre-parses into an
 * object/array when the model output is pure valid JSON. The regression
 * pinned here: a JSON-instructed prompt (re-engagement copy) succeeding
 * meant `out.response` was an OBJECT, and `(out.response ?? "").trim()`
 * threw `trim is not a function` (2026-07-13 consumer-worker Sentry error,
 * evt=reengagement_failed).
 */

import { aiResponseText } from "@/lib/ai/response-text";

describe("aiResponseText", () => {
  it("passes a string response through untouched (caller owns trimming)", () => {
    expect(aiResponseText({ response: "  hello world \n" })).toBe("  hello world \n");
  });

  it("returns '' for a missing, undefined, or null response", () => {
    expect(aiResponseText({})).toBe("");
    expect(aiResponseText({ response: undefined })).toBe("");
    expect(aiResponseText({ response: null })).toBe("");
  });

  it("returns '' for a nullish output object", () => {
    expect(aiResponseText(null)).toBe("");
    expect(aiResponseText(undefined)).toBe("");
  });

  it("re-serializes a pre-parsed object so JSON-expecting callers round-trip (the reengagement crash)", () => {
    const copy = {
      subject:      "Your wants bucket crossed 30% this month",
      previewText:  "See where needs, wants, and savings stand",
      bodyHeadline: "Your three buckets have moved",
    };
    const text = aiResponseText({ response: copy });

    // The exact parse path reengage.ts / extractJsonObject use downstream.
    const match = text.match(/\{[\s\S]*\}/);
    expect(match).not.toBeNull();
    expect(JSON.parse(match![0])).toEqual(copy);
  });

  it("re-serializes a pre-parsed array", () => {
    const rows = [{ id: "a" }, { id: "b" }];
    expect(JSON.parse(aiResponseText({ response: rows }))).toEqual(rows);
  });

  it("stringifies stray primitives (bare JSON scalars are valid model output too)", () => {
    expect(aiResponseText({ response: 42 })).toBe("42");
    expect(aiResponseText({ response: true })).toBe("true");
  });
});
