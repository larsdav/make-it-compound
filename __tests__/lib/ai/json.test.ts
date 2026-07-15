/**
 * extractFirstJsonObject — the loop-proof LLM JSON extractor. Regression for
 * the 2026-07-15 receipt-extract incident: llama-3.1-8b read a Costco PDF
 * correctly, then REPEATED the (valid) JSON block until max_tokens truncated
 * mid-repeat; the old greedy /\{[\s\S]*\}/ regex spanned first-{ to last-}
 * across the repeats and produced unparseable garbage.
 */

import { extractFirstJsonObject } from "@/lib/ai/json";

const BLOCK = '{"isReceipt": true, "merchant": "Costco Same-Day", "totalCents": 16970, "items": [{"name": "Milk, Half Gallon", "amountCents": 450}]}';

describe("extractFirstJsonObject", () => {
  it("returns the first balanced object from a looped, truncated completion", () => {
    const looped = `\n\nHere is the JSON object:\n\`\`\`json\n${BLOCK}\n\`\`\`\nLet me know!\n\`\`\`json\n${BLOCK}\n\`\`\`\n\`\`\`json\n{"isReceipt": true, "merch`;
    const out = extractFirstJsonObject(looped);
    expect(out).toBe(BLOCK);
    expect(() => JSON.parse(out!)).not.toThrow();
  });

  it("handles braces and escaped quotes inside strings", () => {
    const tricky = '{"name": "a {weird} \\"value\\" with } brace", "n": 1} trailing {"x":2}';
    expect(JSON.parse(extractFirstJsonObject(tricky)!)).toEqual({ name: 'a {weird} "value" with } brace', n: 1 });
  });

  it("returns null when no object opens or the first never closes", () => {
    expect(extractFirstJsonObject("no json here")).toBeNull();
    expect(extractFirstJsonObject('{"truncated": [1, 2')).toBeNull();
  });

  it("handles nested objects as one unit", () => {
    const nested = '{"a": {"b": {"c": 1}}, "d": 2}{"second": true}';
    expect(JSON.parse(extractFirstJsonObject(nested)!)).toEqual({ a: { b: { c: 1 } }, d: 2 });
  });
});
