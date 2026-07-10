/**
 * Extracts a single `CREATE TABLE IF NOT EXISTS <name> ( ... );` statement out
 * of a larger schema file by BALANCED-PAREN scanning (not a line-range/regex
 * substring cut) — column bodies contain nested parens (`CHECK (role IN
 * (...))`, `DEFAULT (strftime(...))`), so naively stopping at the first `);`
 * on its own line would either truncate a multi-line CHECK or (as verified
 * against src/db/schema/core.sql while building this harness) overshoot into
 * the CREATE INDEX statements that immediately follow.
 *
 * Used only to seed the ~19 tables that exist in the codebase's *baseline*
 * schema (src/db/schema/*.sql, the pre-migration-file-era tables — see
 * migrations-apply.test.ts for how that set was derived) before replaying
 * src/db/migrations/*.sql on top. Not a general SQL parser — deliberately
 * narrow to `CREATE TABLE IF NOT EXISTS <name> ( ... );`, the one shape every
 * table in these schema files uses (confirmed by grep before writing this).
 */

/**
 * Find the `CREATE TABLE IF NOT EXISTS <tableName> ( ... );` statement for
 * the given table in the given schema file source, and return its exact
 * text (including the `CREATE TABLE` keyword through the trailing `;`).
 * Throws if the table isn't found — callers should know exactly which
 * baseline tables live in which schema file (this harness hardcodes that
 * mapping) rather than silently skip a missing seed.
 */
export function extractCreateTable(schemaSql: string, tableName: string): string {
  // Match the exact header, tolerating any whitespace before the `(`.
  // Also accepts `CREATE VIRTUAL TABLE ... USING fts5(` — transactions_fts is
  // a baseline table too (migration 0133's trigger rebuild is the first
  // migration statement to reference it); the balanced-paren scan below works
  // identically on the fts5 argument list.
  const headerRe = new RegExp(
    `CREATE (?:VIRTUAL )?TABLE IF NOT EXISTS ${tableName}\\s*(?:USING \\w+\\s*)?\\(`,
  );
  const headerMatch = headerRe.exec(schemaSql);
  if (!headerMatch) {
    throw new Error(
      `extractCreateTable: no "CREATE TABLE IF NOT EXISTS ${tableName} (" found`,
    );
  }

  const start = headerMatch.index;
  // Position of the OPEN paren that headerMatch's regex consumed — it's the
  // last character of the match.
  const openParenIdx = start + headerMatch[0].length - 1;

  let depth = 0;
  let i = openParenIdx;
  for (; i < schemaSql.length; i++) {
    const ch = schemaSql[i];
    if (ch === "(") depth++;
    else if (ch === ")") {
      depth--;
      if (depth === 0) break;
    }
  }
  if (depth !== 0) {
    throw new Error(
      `extractCreateTable: unbalanced parens scanning "${tableName}" — reached end of file with depth ${depth}`,
    );
  }
  // i now points at the matching close paren. The statement's terminating
  // `;` should be the next non-whitespace character.
  let semiIdx = i + 1;
  while (semiIdx < schemaSql.length && /\s/.test(schemaSql[semiIdx]!)) semiIdx++;
  if (schemaSql[semiIdx] !== ";") {
    throw new Error(
      `extractCreateTable: expected ";" immediately after "${tableName}"'s closing paren, found ${JSON.stringify(schemaSql.slice(semiIdx, semiIdx + 20))}`,
    );
  }

  return schemaSql.slice(start, semiIdx + 1);
}
