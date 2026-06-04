#!/usr/bin/env tsx
/**
 * Backfill: populate profiles.email (migration 0073) for existing D1 rows.
 *
 * Background
 * ----------
 * profiles.email is a denormalized mirror of Supabase auth.users.email so a
 * D1 row is human-identifiable without a Supabase round-trip. New rows get it
 * on the INSERT in lib/auth/post-login.ts, and every login self-heals the
 * caller's row — but a user who never logs in again would stay NULL forever.
 * This one-shot pass fills every existing row at once by pulling the full
 * Supabase user list and writing the emails into D1.
 *
 * Source of truth is still Supabase; this only writes rows whose stored email
 * is missing or differs, so re-running is idempotent and cheap.
 *
 * Env (read from .env.local via dotenv, same as seed-demo.ts):
 *   NEXT_PUBLIC_SUPABASE_URL      — MUST match the --env target's project
 *   SUPABASE_SERVICE_ROLE_KEY     — service-role key for that same project
 *
 * NOTE: dev and prod are SEPARATE Supabase projects. The creds in your env
 * must belong to the SAME environment you pass via --env, or you'll write the
 * wrong project's emails into D1. The script prints the Supabase URL + D1 db
 * name up front so you can eyeball that they match before applying.
 *
 * Usage
 * -----
 *   npx tsx scripts/backfill-profile-emails.ts                 # dry-run, prod
 *   npx tsx scripts/backfill-profile-emails.ts --env=dev       # dry-run, dev
 *   npx tsx scripts/backfill-profile-emails.ts --apply         # write, prod
 *   npx tsx scripts/backfill-profile-emails.ts --env=dev --apply
 *
 * Dry-run is the default: it lists how many rows would change and writes
 * nothing. --apply executes the D1 UPDATEs.
 */

import { spawnSync } from "node:child_process";
import { writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import path from "node:path";
import { config as loadEnv } from "dotenv";
import { createClient } from "@supabase/supabase-js";

loadEnv({ path: path.join(process.cwd(), ".env.local") });

// ── Args ────────────────────────────────────────────────────────────────────
const args = process.argv.slice(2);
const apply = args.includes("--apply");
const envArg = (args.find((a) => a.startsWith("--env=")) ?? "--env=prod").split("=")[1];
if (envArg !== "prod" && envArg !== "dev") fail(`--env must be "prod" or "dev" (got "${envArg}")`);
const DB_NAME = envArg === "dev" ? "compound-core-dev" : "compound-core";

const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL;
const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!SUPABASE_URL || !SERVICE_KEY) {
  fail("NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be set in .env.local");
}

function fail(msg: string): never {
  console.error(`[backfill-profile-emails] ${msg}`);
  process.exit(1);
}

console.log(
  `[backfill-profile-emails] env=${envArg} db=${DB_NAME} ` +
    `supabase=${SUPABASE_URL} mode=${apply ? "APPLY" : "dry-run"}`,
);

// ── 1. Pull every Supabase user (id + email) ─────────────────────────────────
const admin = createClient(SUPABASE_URL!, SERVICE_KEY!, {
  auth: { autoRefreshToken: false, persistSession: false },
});

const users: Array<{ id: string; email: string }> = [];
const MAX_PAGES = 1000; // 1M users ceiling at perPage=1000 — far beyond our scale
for (let page = 1; page <= MAX_PAGES; page++) {
  const { data, error } = await admin.auth.admin.listUsers({ perPage: 1000, page });
  if (error) fail(`Supabase listUsers failed on page ${page}: ${error.message}`);
  if (!data || data.users.length === 0) break;
  for (const u of data.users) {
    if (u.email) users.push({ id: u.id, email: u.email.toLowerCase() });
  }
  if (data.users.length < 1000) break;
}
console.log(`Pulled ${users.length} Supabase user(s) with an email.`);

// ── 2. Read current D1 emails so we only write rows that actually change ─────
function queryD1<T>(sql: string): T[] {
  const res = spawnSync(
    `npx wrangler d1 execute ${DB_NAME} --remote --json --command="${sql}"`,
    { stdio: ["ignore", "pipe", "pipe"], shell: true, maxBuffer: 256 * 1024 * 1024 },
  );
  const stdout = res.stdout?.toString() ?? "";
  const stderr = res.stderr?.toString() ?? "";
  if (res.status !== 0) fail(`D1 query failed:\n${(stderr || stdout).trim()}`);
  const start = stdout.indexOf("[");
  if (start === -1) fail(`Could not parse D1 JSON output:\n${stdout.trim()}`);
  return JSON.parse(stdout.slice(start))?.[0]?.results ?? [];
}

const existing = queryD1<{ id: string; email: string | null }>(
  "SELECT id, email FROM profiles",
);
const currentById = new Map(existing.map((r) => [r.id, r.email]));

// Only Supabase users that have a profiles row AND whose stored email differs.
const toUpdate = users.filter(
  (u) => currentById.has(u.id) && currentById.get(u.id) !== u.email,
);
const noProfile = users.filter((u) => !currentById.has(u.id)).length;

console.log(
  `\nD1 profiles: ${existing.length} row(s). ` +
    `Need update: ${toUpdate.length}. ` +
    `Already correct: ${users.length - toUpdate.length - noProfile}. ` +
    `Supabase users with no profiles row (skipped): ${noProfile}.`,
);

if (toUpdate.length === 0) {
  console.log("\nNothing to do — every profiles row already has the right email.");
  process.exit(0);
}

if (!apply) {
  console.log(`\nSample of changes (first 10):`);
  for (const u of toUpdate.slice(0, 10)) {
    console.log(`    ${u.id}  ${currentById.get(u.id) ?? "(null)"} → ${u.email}`);
  }
  console.log(`\nDry run — no changes made. Re-run with --apply to write ${toUpdate.length} row(s).`);
  process.exit(0);
}

// ── 3. Apply: batched UPDATEs via a temp .sql file ───────────────────────────
const esc = (s: string) => s.replace(/'/g, "''"); // SQLite single-quote escape
const sql = toUpdate
  .map((u) => `UPDATE profiles SET email='${esc(u.email)}' WHERE id='${esc(u.id)}';`)
  .join("\n");

const file = join(tmpdir(), `mic-profile-emails-${Date.now()}.sql`);
writeFileSync(file, sql);
try {
  console.log(`\nWriting ${toUpdate.length} UPDATE(s) to ${DB_NAME}…`);
  const res = spawnSync(
    `npx wrangler d1 execute ${DB_NAME} --remote --file="${file}"`,
    { stdio: ["ignore", "inherit", "inherit"], shell: true },
  );
  if (res.status !== 0) fail("D1 write failed (see wrangler output above).");
  console.log(`Done — ${toUpdate.length} profiles row(s) backfilled with email.`);
} finally {
  rmSync(file, { force: true });
}
