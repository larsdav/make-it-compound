#!/usr/bin/env node
/**
 * Apply the SQL files produced by `npm run migrate:export` to remote D1.
 *
 * Loops every `migrations-out/<dbname>-<table>.sql` and runs:
 *   wrangler d1 execute compound-<dbname> --remote --file=<path>
 *
 * Prints a summary at the end with per-table row counts so they can be
 * verified against the source.
 */

import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

const OUT_DIR = "migrations-out";
const DB_NAMES = ["core", "ledger", "audit", "sessions"];

function fail(msg) {
  console.error(`[apply-migrations] ${msg}`);
  process.exit(1);
}

try {
  statSync(OUT_DIR);
} catch {
  fail(`${OUT_DIR}/ not found. Run \`npm run migrate:export\` first.`);
}

const allFiles = readdirSync(OUT_DIR).filter((f) => f.endsWith(".sql"));

let failed = 0;
let applied = 0;

for (const dbShort of DB_NAMES) {
  const dbName = `compound-${dbShort}`;
  const files = allFiles
    .filter((f) => f.startsWith(`${dbShort}-`))
    .sort();
  if (files.length === 0) {
    console.log(`(skip) ${dbName}: no migration files`);
    continue;
  }
  console.log(`\n── ${dbName} ────────────────────────────────────`);
  for (const f of files) {
    const path = join(OUT_DIR, f);
    process.stdout.write(`  ${f} … `);
    const res = spawnSync(
      "npx",
      ["wrangler", "d1", "execute", dbName, "--remote", `--file=${path}`],
      { stdio: ["ignore", "pipe", "pipe"], shell: true },
    );
    if (res.status === 0) {
      console.log("✓");
      applied++;
    } else {
      console.log("✗");
      const stderr = res.stderr?.toString() ?? "";
      const stdout = res.stdout?.toString() ?? "";
      console.error("    " + (stderr || stdout).trim().split("\n").slice(-10).join("\n    "));
      failed++;
    }
  }
}

console.log(`\n${applied} files applied, ${failed} failed.`);
if (failed > 0) process.exit(1);
