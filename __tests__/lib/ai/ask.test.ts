/**
 * Ask Compound — classify-output parsing/validation (lib/ai/ask.ts).
 *
 * The guard that matters: a hallucinated intent or DataKey must never reach
 * a fetcher, and every unparseable shape must resolve to null so the caller
 * falls back to the safe default classification.
 */

import { parseClassifyOutput, OFF_TOPIC_REDIRECT, ANSWER_FALLBACK } from "@/lib/ai/ask";

describe("parseClassifyOutput", () => {
  it("parses the llama-style { response } string envelope", () => {
    const out = parseClassifyOutput({
      response: '{"intent":"budget","dataNeeded":["budget_this_month"]}',
    });
    expect(out).toEqual({ intent: "budget", dataNeeded: ["budget_this_month"] });
  });

  it("parses the OpenAI chat-completions envelope (gpt-oss / qwen3)", () => {
    const out = parseClassifyOutput({
      choices: [{ message: { content: '{"intent":"off_topic","dataNeeded":[]}' } }],
    });
    expect(out).toEqual({ intent: "off_topic", dataNeeded: [] });
  });

  it("handles a pre-parsed response object", () => {
    const out = parseClassifyOutput({
      response: { intent: "goals", dataNeeded: ["goals", "savings_rate"] },
    });
    expect(out).toEqual({ intent: "goals", dataNeeded: ["goals", "savings_rate"] });
  });

  it("strips qwen3 <think> blocks and surrounding prose", () => {
    const out = parseClassifyOutput({
      response:
        '<think>The user asks about spending.</think>Sure: {"intent":"spending","dataNeeded":["top_spending_categories"]}',
    });
    expect(out).toEqual({ intent: "spending", dataNeeded: ["top_spending_categories"] });
  });

  it("drops hallucinated data keys but keeps valid ones", () => {
    const out = parseClassifyOutput({
      response: '{"intent":"debt","dataNeeded":["debts","bank_password","forecast"]}',
    });
    expect(out).toEqual({ intent: "debt", dataNeeded: ["debts", "forecast"] });
  });

  it("dedupes repeated data keys", () => {
    const out = parseClassifyOutput({
      response: '{"intent":"budget","dataNeeded":["budget_this_month","budget_this_month"]}',
    });
    expect(out?.dataNeeded).toEqual(["budget_this_month"]);
  });

  it("rejects an unknown intent", () => {
    expect(parseClassifyOutput({ response: '{"intent":"world_domination","dataNeeded":[]}' })).toBeNull();
  });

  it("rejects a missing/non-string intent", () => {
    expect(parseClassifyOutput({ response: '{"dataNeeded":["goals"]}' })).toBeNull();
    expect(parseClassifyOutput({ response: '{"intent":42,"dataNeeded":[]}' })).toBeNull();
  });

  it("treats a non-array dataNeeded as empty", () => {
    expect(parseClassifyOutput({ response: '{"intent":"general","dataNeeded":"all"}' }))
      .toEqual({ intent: "general", dataNeeded: [] });
  });

  it("returns null on null/undefined/garbage", () => {
    expect(parseClassifyOutput(null)).toBeNull();
    expect(parseClassifyOutput(undefined)).toBeNull();
    expect(parseClassifyOutput({ response: "no json here" })).toBeNull();
    expect(parseClassifyOutput({ response: "{broken json" })).toBeNull();
    expect(parseClassifyOutput({ choices: [] })).toBeNull();
  });
});

describe("fallback constants", () => {
  it("are user-facing plain sentences", () => {
    expect(OFF_TOPIC_REDIRECT).toMatch(/Compound data/);
    expect(ANSWER_FALLBACK).toMatch(/rephrasing/);
  });
});
