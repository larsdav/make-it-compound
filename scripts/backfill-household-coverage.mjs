#!/usr/bin/env node
/**
 * Backfill: bring existing household members onto the household-coverage model.
 *
 * Background
 * ----------
 * As of the household-bundling change, a household MEMBER gets /app access
 * whenever the household OWNER's subscription is active/trialing — evaluated
 * at request time in middleware (see gateForApp in
 * schemas/domain/subscription.ts). Nothing is persisted on the member's row;
 * the decision is recomputed each request and cached in KV (`sub-gate:<id>`,
 * 60 s TTL).
 *
 * Because the model is read-time, there is no column to migrate. Two things
 * still warrant a one-shot pass after deploy:
 *
 *   1. REPORT — identify members whose effective access changes. The change
 *      is strictly additive (member access is now `own sub OR owner sub`, a
 *      superset of the old `own sub` rule), so NO member loses access. The
 *      members who matter are those who were gated under the old rule but
 *      whose owner is paying — they GAIN access. This report lets you decide
 *      whether to email them ("good news, you're back in").
 *
 *   2. CACHE BUST — drop the stale `sub-gate:<memberId>` KV entries so the
 *      new gating takes effect immediately instead of waiting out the 60 s
 *      TTL. Idempotent and harmless.
 *
 * Usage
 * -----
 *   node scripts/backfill-household-coverage.mjs                # dry-run, prod
 *   node scripts/backfill-household-coverage.mjs --env=dev      # dry-run, dev
 *   node scripts/backfill-household-coverage.mjs --apply        # bust caches, prod
 *   node scripts/backfill-household-coverage.mjs --env=dev --apply
 *
 * Dry-run is the default — it only reads D1 and prints the report. `--apply`
 * additionally deletes the members' gate-cache keys.
 */

import { spawnSync } from "node:child_process";
import { writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// We invoke wrangler through a shell as a single command string, wrapping the
// dynamic parts (SQL, filenames) in double quotes. cmd.exe does NOT perform
// `<` / `>` redirection inside double quotes, and the quotes also protect
// embedded spaces — so the SQL survives intact on both Windows and POSIX. (A
// bare-arg `shell:false` call can't resolve npx.cmd on Windows.) None of our
// dynamic values contain double quotes, so no further escaping is needed.

// ── Args ──────────────────────────────────────────────────────────────────
const args   = process.argv.slice(2);
const apply  = args.includes("--apply");
const envArg = (args.find((a) => a.startsWith("--env=")) ?? "--env=prod").split("=")[1];
if (envArg !== "prod" && envArg !== "dev") {
  fail(`--env must be "prod" or "dev" (got "${envArg}")`);
}
const isDev   = envArg === "dev";
const DB_NAME = isDev ? "compound-core-dev" : "compound-core";
// KV binding maps to the dev namespace only when wrangler runs with --env dev.
const KV_ENV_FLAGS = isDev ? ["--env", "dev"] : [];

function fail(msg) {
  console.error(`[backfill-household-coverage] ${msg}`);
  process.exit(1);
}

// ── Access predicate — mirrors gateForApp's allow logic ─────────────────────
// active/trialing grants access; a trialing row past trial_ends_at does not.
function grantsAccess(status, trialEndsAt, nowMs) {
  if (status !== "active" && status !== "trialing") return false;
  if (status === "trialing" && trialEndsAt && new Date(trialEndsAt).getTime() < nowMs) {
    return false;
  }
  return true;
}

// ── D1 read ─────────────────────────────────────────────────────────────────
// --command (not --file): --file returns only an execution summary, while
// --command --json returns the actual SELECT rows.
function queryD1(sql) {
  const res = spawnSync(
    `npx wrangler d1 execute ${DB_NAME} --remote --json --command="${sql}"`,
    { stdio: ["ignore", "pipe", "pipe"], shell: true, maxBuffer: 64 * 1024 * 1024 },
  );
  const stdout = res.stdout?.toString() ?? "";
  const stderr = res.stderr?.toString() ?? "";
  if (res.status !== 0) {
    fail(`D1 query failed:\n${(stderr || stdout).trim()}`);
  }
  // `--json` prints a JSON array; tolerate any leading wrangler banner text by
  // slicing from the first bracket.
  const start = stdout.indexOf("[");
  if (start === -1) fail(`Could not parse D1 JSON output:\n${stdout.trim()}`);
  let parsed;
  try {
    parsed = JSON.parse(stdout.slice(start));
  } catch (err) {
    fail(`Could not parse D1 JSON output: ${err.message}\n${stdout.trim()}`);
  }
  return parsed?.[0]?.results ?? [];
}

// ── KV bulk delete ────────────────────────────────────────────────────────
function bulkDeleteKv(keys) {
  if (keys.length === 0) return;
  const file = join(tmpdir(), `mic-household-gate-keys-${Date.now()}.json`);
  writeFileSync(file, JSON.stringify(keys));
  try {
    const envFlags = KV_ENV_FLAGS.join(" ");
    const res = spawnSync(
      `npx wrangler kv bulk delete "${file}" --binding=KV_CACHE --remote --preview false --force ${envFlags}`.trim(),
      { stdio: ["ignore", "pipe", "pipe"], shell: true },
    );
    if (res.status !== 0) {
      const stderr = res.stderr?.toString() ?? "";
      const stdout = res.stdout?.toString() ?? "";
      fail(`KV bulk delete failed:\n${(stderr || stdout).trim()}`);
    }
  } finally {
    rmSync(file, { force: true });
  }
}

// ── Main ─────────────────────────────────────────────────────────────────
console.log(
  `[backfill-household-coverage] env=${envArg} db=${DB_NAME} mode=${apply ? "APPLY" : "dry-run"}`,
);

// One query: every non-owner household member, joined to the owner's sub and
// the member's own sub.
const rows = queryD1(
  "SELECT p.id AS member_id, h.id AS household_id, h.owner_id, " +
  "os.status AS owner_status, os.trial_ends_at AS owner_trial, " +
  "ms.status AS member_status, ms.trial_ends_at AS member_trial " +
  "FROM profiles p " +
  "JOIN households h ON h.id = p.household_id " +
  "LEFT JOIN subscriptions os ON os.user_id = h.owner_id " +
  "LEFT JOIN subscriptions ms ON ms.user_id = p.id " +
  "WHERE p.household_id IS NOT NULL AND p.id <> h.owner_id",
);

const nowMs = Date.now();
const gainsAccess = [];   // were gated by own sub, now covered by owner
const alreadyHad  = [];   // own sub already grants access (no-op)
const stillGated  = [];   // neither owner nor member sub grants → coverage-ended

for (const r of rows) {
  const ownerCovers = grantsAccess(r.owner_status, r.owner_trial, nowMs);
  const memberOwn   = grantsAccess(r.member_status, r.member_trial, nowMs);
  if (memberOwn)         alreadyHad.push(r);
  else if (ownerCovers)  gainsAccess.push(r);
  else                   stillGated.push(r);
}

const fmt = (r) =>
  `    member=${r.member_id} household=${r.household_id} ` +
  `owner_sub=${r.owner_status ?? "none"} member_sub=${r.member_status ?? "none"}`;

console.log(`\nScanned ${rows.length} household member(s).\n`);
console.log(`GAINS ACCESS (owner pays, member was gated): ${gainsAccess.length}`);
gainsAccess.forEach((r) => console.log(fmt(r)));
console.log(`\nALREADY HAD ACCESS (own sub valid; no change): ${alreadyHad.length}`);
console.log(`STILL GATED (no owner or own coverage → coverage-ended page): ${stillGated.length}`);
stillGated.forEach((r) => console.log(fmt(r)));

if (!apply) {
  console.log(
    `\nDry run — no changes made. Re-run with --apply to bust the gate cache ` +
    `for all ${rows.length} member(s) so the new gating takes effect immediately.`,
  );
  process.exit(0);
}

// Apply: bust the gate cache for every member so middleware recomputes their
// decision under the new (household-aware) logic on the next request. Owners'
// gating is unchanged, so they're left alone.
const memberKeys = rows.map((r) => `sub-gate:${r.member_id}`);
console.log(`\nBusting ${memberKeys.length} gate-cache key(s)…`);
bulkDeleteKv(memberKeys);
console.log(
  `Done. ${gainsAccess.length} member(s) gained access; ` +
  `${memberKeys.length} cache key(s) cleared.`,
);
