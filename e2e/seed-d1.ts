/**
 * D1 seed script for E2E test data.
 *
 * Run AFTER the Playwright global setup has created Supabase users:
 *   npx tsx e2e/seed-d1.ts [--env dev|local]
 *
 * Reads e2e/.auth/test-users.json (written by global-setup) for the
 * resolved Supabase user UUIDs, then upserts the matching D1 rows
 * (profiles + subscriptions + coach_profiles) into compound-core-dev
 * (remote) or the local Wrangler D1 (preview).
 *
 * Options:
 *   --env dev    Target remote compound-core-dev (default)
 *   --env local  Target local .wrangler/state/v3/d1/ SQLite
 *
 * Safe to re-run — all statements use INSERT OR REPLACE / INSERT OR IGNORE.
 */

import { execFileSync } from "child_process";
import fs from "fs";
import path from "path";
import { AUTH_DIR } from "./config";

const args = process.argv.slice(2);
const envFlag = args.includes("--env") ? args[args.indexOf("--env") + 1] : "dev";
const isLocal = envFlag === "local";

const DB_NAME = isLocal ? "compound-core" : "compound-core-dev";

// Build the wrangler argument list.  Using execFileSync (no shell) so the SQL
// string is passed as a single argv element — no shell metacharacter risk.
function wranglerArgs(sql: string): string[] {
  const base = ["wrangler", "d1", "execute", DB_NAME, "--command", sql];
  if (!isLocal) base.splice(4, 0, "--remote", "--env", "dev");
  return base;
}

function d1(sql: string) {
  const [bin, ...argv] = wranglerArgs(sql);
  if (!bin) throw new Error("wranglerArgs returned an empty arg list");
  try {
    execFileSync("npx", [bin, ...argv], { stdio: "pipe" });
  } catch (e: unknown) {
    const err = e as { stderr?: Buffer; stdout?: Buffer };
    throw new Error(
      `D1 execute failed:\n${err.stderr?.toString()}\n${err.stdout?.toString()}`
    );
  }
}

function main() {
  const idsFile = path.join(AUTH_DIR, "test-users.json");
  if (!fs.existsSync(idsFile)) {
    throw new Error(
      "e2e/.auth/test-users.json not found.\n" +
      "Run `npx playwright test` (or `npx tsx e2e/global-setup.ts`) first."
    );
  }

  const ids: { consumer: string; coach: string; cancelled: string } =
    JSON.parse(fs.readFileSync(idsFile, "utf8"));

  console.log(`[seed-d1] Seeding ${DB_NAME} (${isLocal ? "local" : "remote"})...`);
  console.log(`[seed-d1] consumer  = ${ids.consumer}`);
  console.log(`[seed-d1] coach     = ${ids.coach}`);
  console.log(`[seed-d1] cancelled = ${ids.cancelled}`);

  // ── profiles ─────────────────────────────────────────────────────────────
  // Insert if absent. onboarding_completed_at is set so middleware doesn't
  // redirect these users to /app/onboarding on every request.
  const insertProfile = (id: string, fullName: string, role: string) =>
    `INSERT OR IGNORE INTO profiles (id, full_name, role, status, onboarding_completed_at)
     VALUES ('${id}', '${fullName}', '${role}', 'active', strftime('%Y-%m-%dT%H:%M:%fZ','now'));`;

  d1(insertProfile(ids.consumer, "E2E Consumer", "customer"));
  d1(insertProfile(ids.coach,    "E2E Coach",    "coach"));
  d1(insertProfile(ids.cancelled,"E2E Cancelled","customer"));
  console.log("[seed-d1] Profiles inserted.");

  // ── subscriptions (consumer) ──────────────────────────────────────────────
  // consumer → active monthly subscription
  d1(`INSERT OR REPLACE INTO subscriptions
       (id, user_id, plan, status, current_period_ends_at)
     VALUES
       ('e2e-sub-consumer', '${ids.consumer}', 'monthly', 'active',
        strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '+30 days'));`);

  // cancelled → no row at all (absence = no subscription; middleware redirects to /pricing)
  d1(`DELETE FROM subscriptions WHERE user_id = '${ids.cancelled}';`);

  console.log("[seed-d1] Consumer subscriptions set.");

  // ── coach_profiles + coach_subscriptions ─────────────────────────────────
  d1(`INSERT OR IGNORE INTO coach_profiles
       (id, display_name, application_status, connection_code, approved_at)
     VALUES
       ('${ids.coach}', 'E2E Coach', 'approved', 'MIC-E2ETEST',
        strftime('%Y-%m-%dT%H:%M:%fZ','now'));`);

  d1(`INSERT OR REPLACE INTO coach_subscriptions
       (id, coach_id, plan, status, client_limit, current_period_ends_at)
     VALUES
       ('e2e-sub-coach', '${ids.coach}', 'starter', 'active', 10,
        strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '+30 days'));`);

  console.log("[seed-d1] Coach profile and subscription set.");
  console.log("[seed-d1] Done. Test data is ready.");
}

main();
