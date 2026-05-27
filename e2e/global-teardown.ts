/**
 * Playwright global teardown — runs once after all tests.
 *
 * Deletes the Supabase test users created by global-setup.  Skips
 * gracefully if the IDs file doesn't exist or a user was already deleted.
 *
 * To skip teardown (keep users for debugging), set:
 *   PLAYWRIGHT_SKIP_TEARDOWN=1
 */

import fs from "fs";
import path from "path";
import { createClient } from "@supabase/supabase-js";
import { AUTH_DIR } from "./config";

async function globalTeardown() {
  // In local dev, keep test users around so you don't have to re-run seed-d1
  // after every test invocation.  Set PLAYWRIGHT_FORCE_TEARDOWN=1 to override,
  // or run in CI (where it always tears down).
  const inCI = Boolean(process.env.CI);
  const forceClean = process.env.PLAYWRIGHT_FORCE_TEARDOWN === "1";
  if (!inCI && !forceClean) {
    console.log(
      "[playwright] Teardown skipped in local dev. " +
      "Set PLAYWRIGHT_FORCE_TEARDOWN=1 to clean up test users."
    );
    return;
  }

  const idsFile = path.join(AUTH_DIR, "test-users.json");
  if (!fs.existsSync(idsFile)) {
    console.log("[playwright] No test-users.json found — nothing to clean up.");
    return;
  }

  const serviceKey = process.env.PLAYWRIGHT_SUPABASE_SERVICE_KEY
    ?? process.env.SUPABASE_SERVICE_ROLE_KEY;
  const supabaseUrl = process.env.PLAYWRIGHT_SUPABASE_URL
    ?? process.env.NEXT_PUBLIC_SUPABASE_URL
    ?? "https://dkbkxcjoasijpditqrqw.supabase.co";

  if (!serviceKey) {
    console.warn("[playwright] No service key — skipping Supabase user cleanup.");
    return;
  }

  const admin = createClient(supabaseUrl, serviceKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  const ids: Record<string, string> = JSON.parse(fs.readFileSync(idsFile, "utf8"));

  for (const [role, userId] of Object.entries(ids)) {
    const { error } = await admin.auth.admin.deleteUser(userId);
    if (error) {
      console.warn(`[playwright] Could not delete ${role} user ${userId}: ${error.message}`);
    } else {
      console.log(`[playwright] Deleted test user: ${role} (${userId})`);
    }
  }

  // Clean up auth state files
  for (const file of fs.readdirSync(AUTH_DIR)) {
    fs.unlinkSync(path.join(AUTH_DIR, file));
  }

  console.log("[playwright] Teardown complete.");
}

export default globalTeardown;
