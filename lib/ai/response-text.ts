/**
 * Normalizing read of a Workers AI text-generation `response` field.
 *
 * `env.AI.run()` returns `response` as a string normally, but the runtime
 * pre-parses model output that is pure valid JSON into the parsed
 * object/array instead — the same quirk the categorizers already handle
 * (lib/ai/categorize.ts, lib/budget-methods/categorize-shared.ts). For
 * prompts that ASK for JSON (re-engagement copy), that means the model's
 * SUCCESS case arrives as an object, and `(out.response ?? "").trim()`
 * throws `trim is not a function` — the 2026-07-13 `reengagement_failed`
 * production error on the consumer worker.
 *
 * Every text-mode `AI.run` call site reads its output through this helper.
 * Objects/arrays are re-serialized so JSON-expecting callers' extract-and-
 * parse step round-trips to the same value; nullish becomes ""; stray
 * primitives (a model replying `42` is valid JSON too) are stringified.
 * Callers keep their own `.trim()`/validation — this only guarantees
 * "some string", never quality.
 */
export function aiResponseText(out: { response?: unknown } | null | undefined): string {
  const response = out?.response;
  if (typeof response === "string") return response;
  if (response == null) return "";
  if (typeof response === "object") {
    try {
      return JSON.stringify(response);
    } catch {
      return "";
    }
  }
  return String(response);
}
