#!/usr/bin/env node
/**
 * Backfill: seal NULL-hashed audit_log rows into the tamper-evident hash chain.
 *
 * Background
 * ----------
 * audit_log rows carry a hash chain (prev_hash / row_hash) computed by
 * lib/audit-core.insertAuditRowWithEnv. For a while, three worker-side writers
 * (the daily cron, stale-items cron, and the early queue consumer) wrote rows
 * with raw INSERTs that left prev_hash / row_hash NULL, plus there are some
 * pre-chain legacy rows (e.g. ANOMALY_DETECTED, plaid_sync_failed). The chain
 * verifier (verifyAuditChainRows) only scans `WHERE row_hash IS NOT NULL`, so
 * those rows sit OUTSIDE the chain — present but unattested. The writers are
 * now fixed; this one-shot pass seals the rows already written NULL.
 *
 * Approach — additive, non-destructive
 * -------------------------------------
 * Existing sealed rows are NEVER modified (rewriting an attested row's hash
 * would itself look like tampering, and could launder a prior edit). We only
 * fill prev_hash / row_hash on rows where they are currently NULL.
 *
 * The production verifier orders rows by `created_at ASC` only — with NO
 * tiebreak — so within an equal-millisecond group the scan order is unstable.
 * To stay correct regardless of that order, each backfilled row anchors its
 * prev_hash to the row_hash of the last row with a STRICTLY EARLIER created_at
 * (never a same-millisecond sibling). The verifier's rule 2 then always holds:
 * a strictly-earlier row is guaranteed to be scanned first, so its hash is in
 * the known set by the time the backfilled row is checked. This produces
 * branches off the main chain, which the verifier explicitly tolerates (see
 * verifyAuditChainRows — concurrent inserts already branch the same way).
 *
 * row_hash = SHA-256(canonical_payload + prev_hash), where canonical_payload
 * is the sorted-key JSON of (id, user_id, action, resource_type, resource_id,
 * success, metadata, created_at). This MUST match lib/audit-core exactly.
 *
 * Safety
 * ------
 *  - Dry-run by default. Prints what would change. `--apply` to write.
 *  - Before applying, the CURRENT chain (existing non-NULL rows) is verified.
 *    If it is already broken, we abort unless `--force` is given — sealing on
 *    top of an already-broken chain would obscure the existing break.
 *  - The affected ids (currently NULL) are dumped to a local backup JSON so
 *    the change is trivially reversible: re-NULL those rows.
 *  - After applying, the full chain is re-read with the verifier's own query
 *    and re-verified; the script fails loudly if anything does not reconcile.
 *
 * Usage
 * -----
 *   node scripts/backfill-audit-hashes.mjs                 # dry-run, prod
 *   node scripts/backfill-audit-hashes.mjs --env=dev       # dry-run, dev
 *   node scripts/backfill-audit-hashes.mjs --env=dev --apply
 *   node scripts/backfill-audit-hashes.mjs --apply         # seal prod
 */

import { spawnSync } from "node:child_process";
import { writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import crypto from "node:crypto";

// ── Args ────────────────────────────────────────────────────────────────────
const args   = process.argv.slice(2);
const apply  = args.includes("--apply");
const force  = args.includes("--force");
const envArg = (args.find((a) => a.startsWith("--env=")) ?? "--env=prod").split("=")[1];
if (envArg !== "prod" && envArg !== "dev") {
  fail(`--env must be "prod" or "dev" (got "${envArg}")`);
}
const DB_NAME = envArg === "dev" ? "compound-audit-dev" : "compound-audit";

function fail(msg) {
  console.error(`[backfill-audit-hashes] ${msg}`);
  process.exit(1);
}

// ── Hash chain primitives — MUST match lib/audit-core.ts byte-for-byte ───────
const GENESIS_HASH = "0".repeat(64);

function canonicalRowPayload(row) {
  return JSON.stringify({
    id:            row.id,
    user_id:       row.user_id,
    action:        row.action,
    resource_type: row.resource_type,
    resource_id:   row.resource_id,
    success:       row.success,
    metadata:      row.metadata,
    created_at:    row.created_at,
  });
}

function computeRowHash(row, prevHash) {
  return crypto.createHash("sha256").update(canonicalRowPayload(row) + prevHash, "utf8").digest("hex");
}

// ── D1 read (--command --json returns SELECT rows) ───────────────────────────
function queryD1(sql) {
  const res = spawnSync(
    `npx wrangler d1 execute ${DB_NAME} --remote --json --command="${sql}"`,
    { stdio: ["ignore", "pipe", "pipe"], shell: true, maxBuffer: 128 * 1024 * 1024 },
  );
  const stdout = res.stdout?.toString() ?? "";
  const stderr = res.stderr?.toString() ?? "";
  if (res.status !== 0) fail(`D1 query failed:\n${(stderr || stdout).trim()}`);
  const start = stdout.indexOf("[");
  if (start === -1) fail(`Could not parse D1 JSON output:\n${stdout.trim()}`);
  try {
    return JSON.parse(stdout.slice(start))?.[0]?.results ?? [];
  } catch (err) {
    fail(`Could not parse D1 JSON output: ${err.message}\n${stdout.trim()}`);
  }
}

// ── D1 write (a batch of statements via --file) ──────────────────────────────
function executeD1File(sql) {
  const file = join(tmpdir(), `mic-audit-backfill-${Date.now()}.sql`);
  writeFileSync(file, sql, "utf8");
  try {
    const res = spawnSync(
      `npx wrangler d1 execute ${DB_NAME} --remote --file="${file}"`,
      { stdio: ["ignore", "pipe", "pipe"], shell: true, maxBuffer: 128 * 1024 * 1024 },
    );
    if (res.status !== 0) {
      const stderr = res.stderr?.toString() ?? "";
      const stdout = res.stdout?.toString() ?? "";
      fail(`D1 apply failed:\n${(stderr || stdout).trim()}`);
    }
  } finally {
    rmSync(file, { force: true });
  }
}

// Documented, accepted chain breaks (GDPR-erasure registry). Kept in sync with
// lib/audit-known-breaks.ts — exact (orphanId -> deletedParentHash) pairs that
// the verifier forgives for rule 2 ONLY. This .mjs can't import the TS module,
// so the pairs are mirrored here; update both together.
const KNOWN_BREAKS = new Map([
  ["74d0dc8b-321a-4ae7-8e1b-b01d52fb6056", "68b00b9a15c29e71f38f97589f63736b4940520eabd7648ee92269828fd83663"],
  ["c844f620-db71-4432-a878-d28db5dde9ca", "8f1b0c258c6d5887593e3e76d89c3293784bd3b3e6196ea6deb9d346f2d10492"],
  ["a0b214ee-9461-468b-bda9-9108d88523c5", "a232ebf7f04a3f983ce79015e46b25cd9e85a77c4251ea4b085a37baa750f6a9"],
  ["1e01e43d-675e-4141-97c0-52d940be39ae", "0664bf97407d3a8a9b9e4755610be51f42caffb4aa20f46d234dd9a4ecf86009"],
  ["3dac08b8-a6b2-47b4-bbcc-ef5f99270a92", "7dc68a42d2c2434852aa2d3e5c95a69df9937501ba89514f1446bf0e8554206c"],
]);

// ── Verifier — mirrors lib/audit.verifyAuditChainRows (two-pass membership) ──
// rows: non-NULL row_hash rows, ordered created_at ASC. Returns broken ids.
// Order-independent: gather every hash first, then require each prev_hash to
// resolve to some surviving row (or genesis/boundary), so concurrent inserts
// whose created_at order inverts their commit order are not false-flagged.
function verifyChain(rows) {
  const broken = [];
  const present = new Set([GENESIS_HASH]);
  if (rows.length > 0) present.add(rows[0].prev_hash);
  for (const row of rows) present.add(row.row_hash);
  for (const row of rows) {
    const recomputed = computeRowHash(row, row.prev_hash);
    if (recomputed !== row.row_hash) broken.push(row.id);              // rule 1 — never forgiven
    else if (!present.has(row.prev_hash) && KNOWN_BREAKS.get(row.id) !== row.prev_hash) broken.push(row.id);
  }
  return broken;
}

// ── Main ─────────────────────────────────────────────────────────────────────
console.log(`[backfill-audit-hashes] env=${envArg} db=${DB_NAME} mode=${apply ? "APPLY" : "dry-run"}`);

const COLS = "id, user_id, action, resource_type, resource_id, success, metadata, created_at, prev_hash, row_hash";

// 1. Verify the EXISTING chain (sealed rows only), exactly as the cron does.
const sealed = queryD1(
  `SELECT ${COLS} FROM audit_log WHERE row_hash IS NOT NULL ORDER BY created_at ASC`,
);
const preBroken = verifyChain(sealed);
console.log(`\nExisting chain: ${sealed.length} sealed row(s), ${preBroken.length} broken.`);
if (preBroken.length > 0) {
  console.log(`  broken ids: ${preBroken.slice(0, 20).join(", ")}${preBroken.length > 20 ? " …" : ""}`);
  if (!force) {
    fail(
      `Existing chain is already broken — refusing to seal on top of it.\n` +
      `Investigate the break first (preserve evidence). Re-run with --force only\n` +
      `if you understand that backfilling will not fix or hide the existing break.`,
    );
  }
  console.log(`  --force given: proceeding despite the broken existing chain.`);
}

// 2. Read ALL rows (incl. NULL-hashed) in the verifier's ordering.
const all = queryD1(`SELECT ${COLS} FROM audit_log ORDER BY created_at ASC`);
const nullRows = all.filter((r) => r.row_hash === null || r.row_hash === undefined);
console.log(`\nTotal rows: ${all.length}. NULL-hashed (to seal): ${nullRows.length}.`);
if (nullRows.length === 0) {
  console.log(`Nothing to backfill — chain already complete.`);
  process.exit(0);
}

const byAction = {};
for (const r of nullRows) byAction[r.action] = (byAction[r.action] ?? 0) + 1;
console.log(`  by action: ${Object.entries(byAction).map(([a, c]) => `${a}=${c}`).join(", ")}`);

// 3. Thread the chain in created_at-group order. Each NULL row anchors to the
//    hash of the last row in a STRICTLY EARLIER created_at group (never a
//    same-ms sibling), so the verifier reconciles it regardless of intra-group
//    scan order. Existing sealed rows are read but never modified.
const updates = [];
let anchor = GENESIS_HASH; // hash carried from the last strictly-earlier group
let i = 0;
while (i < all.length) {
  const ts = all[i].created_at;
  let j = i;
  let lastHashInGroup = anchor;
  while (j < all.length && all[j].created_at === ts) {
    const row = all[j];
    if (row.row_hash !== null && row.row_hash !== undefined) {
      lastHashInGroup = row.row_hash; // existing sealed row — leave as-is
    } else {
      const rowHash = computeRowHash(row, anchor);
      updates.push({ id: row.id, prevHash: anchor, rowHash });
      lastHashInGroup = rowHash;
    }
    j++;
  }
  anchor = lastHashInGroup;
  i = j;
}

console.log(`\nComputed ${updates.length} hash(es) to write.`);

if (!apply) {
  console.log(`\nDry run — no changes made. Re-run with --apply to seal these rows.`);
  process.exit(0);
}

// 4. Backup the affected ids (currently NULL) so the change is reversible.
const backup = join(process.cwd(), `audit-backfill-backup-${envArg}-${Date.now()}.json`);
writeFileSync(backup, JSON.stringify({ db: DB_NAME, ids: updates.map((u) => u.id) }, null, 2), "utf8");
console.log(`Backup of affected ids → ${backup}`);
console.log(`  (revert with: UPDATE audit_log SET prev_hash=NULL, row_hash=NULL WHERE id IN (...))`);

// 5. Apply. One UPDATE per row; hex hashes + UUID ids are quote-safe.
const sql =
  updates
    .map((u) => `UPDATE audit_log SET prev_hash='${u.prevHash}', row_hash='${u.rowHash}' WHERE id='${u.id}' AND row_hash IS NULL;`)
    .join("\n") + "\n";
console.log(`\nApplying ${updates.length} update(s) to ${DB_NAME}…`);
executeD1File(sql);

// 6. Re-verify the full chain with the verifier's own query.
const after = queryD1(
  `SELECT ${COLS} FROM audit_log WHERE row_hash IS NOT NULL ORDER BY created_at ASC`,
);
const postBroken = verifyChain(after);
console.log(`\nPost-apply: ${after.length} sealed row(s), ${postBroken.length} broken.`);
if (postBroken.length > 0) {
  console.log(`  broken ids: ${postBroken.slice(0, 20).join(", ")}${postBroken.length > 20 ? " …" : ""}`);
  fail(`Chain did NOT reconcile after backfill — investigate. Backup: ${backup}`);
}
console.log(`Done. All ${after.length} rows reconcile against the tamper-evident chain.`);
