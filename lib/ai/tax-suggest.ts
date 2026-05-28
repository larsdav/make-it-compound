/**
 * Workers AI tax-line suggester.
 *
 * Given a list of category names (the user's own categories from D1),
 * suggest the most likely IRS tax-line bucket for each. Used by the
 * /app/taxes page to pre-fill the editor with sensible defaults the user
 * can confirm or change.
 *
 * Output is keyed by category name → tax_line (one of TAX_LINES) or null.
 * KV-cached forever per (userId, sha1 of category list) so subsequent
 * visits don't re-run the model.
 */

import type { CompoundEnv } from "@/lib/db/env";
import { aiRunGatewayOpts } from "./gateway";

const MODEL = "@cf/meta/llama-3.1-8b-instruct-fast";

export const TAX_LINES = [
  "charitable",
  "medical",
  "state_taxes",
  "business_expense",
  "education",
  "child_care",
] as const;
export type TaxLine = typeof TAX_LINES[number];

export type TaxSuggestionMap = Record<string, TaxLine | null>;

async function fingerprint(names: string[]): Promise<string> {
  const buf = new TextEncoder().encode(names.slice().sort().join("|"));
  const hash = await crypto.subtle.digest("SHA-1", buf);
  return Array.from(new Uint8Array(hash)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

function buildPrompt(names: string[]): string {
  return `For each budget category below, pick the ONE most likely US federal tax-deduction line, or null if it is not deductible for a typical filer.

Valid tax lines: ${TAX_LINES.join(", ")}.

Output a JSON object whose keys are the category names exactly as given, and whose values are the chosen tax line or null. No prose, no markdown.

Categories:
${names.map((n) => `- ${n}`).join("\n")}`;
}

export async function suggestTaxLines(
  userId: string,
  categoryNames: string[],
  env: CompoundEnv,
): Promise<TaxSuggestionMap> {
  if (categoryNames.length === 0) return {};

  const fp = await fingerprint(categoryNames);
  const cacheKey = `ai:tax-suggest:${userId}:${fp}`;
  const cached = await env.KV_CACHE.get(cacheKey);
  if (cached) {
    try { return JSON.parse(cached) as TaxSuggestionMap; } catch { /* fall through */ }
  }

  const validSet = new Set<string>(TAX_LINES);
  let result: TaxSuggestionMap | null = null;

  try {
    const out = (await env.AI.run(MODEL, {
      messages:   [{ role: "user", content: buildPrompt(categoryNames) }],
      max_tokens: 400,
    }, aiRunGatewayOpts("tax_suggest", 60 * 60 * 24 * 30))) as { response?: string };

    const raw = (out.response ?? "").trim();
    const match = raw.match(/\{[\s\S]*\}/);
    if (match) {
      const parsed = JSON.parse(match[0]) as Record<string, unknown>;
      result = {};
      for (const name of categoryNames) {
        const v = parsed[name];
        if (typeof v === "string" && validSet.has(v)) {
          result[name] = v as TaxLine;
        } else {
          result[name] = null;
        }
      }
    }
  } catch {
    // AI call failed — don't cache so the next visit retries
  }

  if (result !== null) {
    await env.KV_CACHE.put(cacheKey, JSON.stringify(result), { expirationTtl: 30 * 24 * 60 * 60 });
  } else {
    result = Object.fromEntries(categoryNames.map((n) => [n, null]));
  }

  return result;
}
