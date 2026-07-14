/**
 * Content chunker — the fix for `body.slice(0, 2000)` making ~85% of a long
 * post invisible to blog search (2026-07-14).
 */

import { chunkContentText } from "@/lib/ai/embeddings";

describe("chunkContentText", () => {
  it("returns a single chunk for short text", () => {
    expect(chunkContentText("A short post body.")).toEqual(["A short post body."]);
  });

  it("returns [] for empty/whitespace text", () => {
    expect(chunkContentText("   \n  ")).toEqual([]);
  });

  it("covers the ENTIRE text — nothing beyond position 2000 is lost", () => {
    const sentences = Array.from({ length: 120 }, (_, i) => `Sentence number ${i} talks about topic ${i}.`);
    const text = sentences.join(" ");
    const chunks = chunkContentText(text);

    expect(chunks.length).toBeGreaterThan(2);
    // The final sentence (far past the old 2000-char cutoff) must be present.
    expect(chunks.some((c) => c.includes("Sentence number 119"))).toBe(true);
    // Every chunk respects the size target (plus the carried overlap sentence).
    for (const c of chunks) expect(c.length).toBeLessThanOrEqual(1100 + 200);
  });

  it("splits on sentence boundaries with a carried overlap sentence", () => {
    const text = Array.from({ length: 40 }, (_, i) => `Alpha bravo charlie delta echo foxtrot ${i}.`).join(" ");
    const chunks = chunkContentText(text, 300);
    expect(chunks.length).toBeGreaterThan(1);
    // Overlap: the first sentence of chunk N is the last sentence of chunk N-1.
    const lastOfFirst = chunks[0]!.split(/(?<=\.)\s+/).pop()!;
    expect(chunks[1]!.startsWith(lastOfFirst)).toBe(true);
  });

  it("hard-splits a pathological single sentence and caps total chunks", () => {
    const noPunctuation = "word ".repeat(20_000);
    const chunks = chunkContentText(noPunctuation);
    expect(chunks.length).toBeLessThanOrEqual(40);
    for (const c of chunks) expect(c.length).toBeLessThanOrEqual(1100 + 200);
  });
});
