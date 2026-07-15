/**
 * Extract the FIRST balanced JSON object from LLM output. Never use a
 * greedy first-{-to-last-} regex for this: small models at temperature 0
 * can LOOP, emitting the same (correct) JSON block repeatedly until
 * max_tokens truncates mid-repeat — the 2026-07-15 receipt-extract Costco
 * trace read the receipt perfectly and still parsed as garbage under the
 * greedy regex. Brace-scanning with string awareness makes repetition and
 * truncation harmless: the first complete object wins, the tail is ignored.
 */
export function extractFirstJsonObject(text: string): string | null {
  const start = text.indexOf("{");
  if (start === -1) return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i]!;
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) return text.slice(start, i + 1);
    }
  }
  return null; // truncated before the first object closed
}
