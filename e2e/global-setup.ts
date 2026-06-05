/**
 * Playwright global setup — runs once before all tests.
 *
 * Responsibilities:
 *  1. Create three test users in Supabase (idempotent — safe to re-run).
 *  2. Sign each in and write a storageState JSON file under e2e/.auth/ that
 *     Playwright fixtures can inject as pre-authenticated browser state.
 *  3. Write e2e/.auth/test-users.json with the resolved Supabase user IDs so
 *     the companion e2e/seed-d1.ts script can insert the matching D1 rows.
 *
 * Environment variables (all required):
 *   PLAYWRIGHT_SUPABASE_URL          Supabase project URL
 *   PLAYWRIGHT_SUPABASE_ANON_KEY     Supabase anon key
 *   PLAYWRIGHT_SUPABASE_SERVICE_KEY  Supabase service-role key
 *
 * These default to the dev-project values already in .env.local when the
 * target is dev.makeitcompound.com.  Set them explicitly for CI or a
 * different environment.
 */

import fs from "fs";
import path from "path";
import { createClient } from "@supabase/supabase-js";
import type { Session } from "@supabase/supabase-js";
import { TEST_USERS, AUTH_DIR } from "./config";

// @supabase/ssr encodes the session as `base64-<base64url(JSON.stringify(session))>`
// The middleware reads this via jwt-fast.ts → readAccessToken().
function encodeSessionCookie(session: Session): string {
  const json = JSON.stringify(session);
  const b64 = Buffer.from(json).toString("base64url");
  return `base64-${b64}`;
}

// Derive the cookie name from the Supabase project URL.
// Pattern: sb-<project-ref>-auth-token
function sessionCookieName(supabaseUrl: string): string {
  const ref = new URL(supabaseUrl).hostname.split(".")[0];
  return `sb-${ref}-auth-token`;
}

// Build a Playwright storageState object that the app's middleware will accept.
function buildStorageState(
  session: Session,
  baseUrl: string,
  supabaseUrl: string
) {
  const hostname = new URL(baseUrl).hostname;
  const cookieName = sessionCookieName(supabaseUrl);
  const cookieValue = encodeSessionCookie(session);
  const isLocalhost = hostname === "localhost" || hostname === "127.0.0.1";

  return {
    cookies: [
      {
        name: cookieName,
        value: cookieValue,
        domain: hostname,
        path: "/",
        expires: session.expires_at ?? -1,
        httpOnly: true,
        secure: !isLocalhost,
        sameSite: "Lax" as const,
      },
    ],
    origins: [],
  };
}

async function globalSetup() {
  // Skip if all auth state files already exist (local dev workflow: keep users
  // between runs until a forced teardown).  Delete e2e/.auth/*.json to force
  // a full re-create, or set PLAYWRIGHT_FORCE_SETUP=1.
  const allExist = Object.values(TEST_USERS).every((spec) =>
    fs.existsSync(spec.storageState)
  );
  if (allExist && process.env.PLAYWRIGHT_FORCE_SETUP !== "1") {
    console.log(
      "[playwright] Auth state files already exist — skipping user setup. " +
      "Set PLAYWRIGHT_FORCE_SETUP=1 to recreate."
    );
    return;
  }

  const supabaseUrl = process.env.PLAYWRIGHT_SUPABASE_URL
    ?? process.env.NEXT_PUBLIC_SUPABASE_URL
    ?? "https://dkbkxcjoasijpditqrqw.supabase.co";

  const anonKey = process.env.PLAYWRIGHT_SUPABASE_ANON_KEY
    ?? process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

  const serviceKey = process.env.PLAYWRIGHT_SUPABASE_SERVICE_KEY
    ?? process.env.SUPABASE_SERVICE_ROLE_KEY;

  const baseUrl = process.env.PLAYWRIGHT_BASE_URL ?? "https://dev.makeitcompound.com";

  // If credentials look like CI build placeholders, skip Supabase user creation
  // and write empty stub auth files. The 88 next-dev tests don't use auth
  // fixtures at all — they hit public routes and unauthenticated API endpoints.
  // CF-runtime tests that need real sessions are guarded by requiresCfRuntime()
  // and will be skipped in this mode anyway.
  const isPlaceholder = (v: string | undefined) =>
    !v || v.startsWith("ci_placeholder") || v === "test-anon-key";

  if (!anonKey || !serviceKey || isPlaceholder(serviceKey) || isPlaceholder(anonKey)) {
    console.log(
      "[playwright] Supabase credentials absent or placeholder — writing stub auth files. " +
      "Auth-dependent tests (CF-runtime) will be skipped."
    );
    fs.mkdirSync(AUTH_DIR, { recursive: true });
    const emptyState = JSON.stringify({ cookies: [], origins: [] }, null, 2);
    for (const spec of Object.values(TEST_USERS)) {
      fs.writeFileSync(spec.storageState, emptyState);
    }
    fs.writeFileSync(path.join(AUTH_DIR, "test-users.json"), JSON.stringify({}, null, 2));
    return;
  }

  const admin = createClient(supabaseUrl, serviceKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
  const client = createClient(supabaseUrl, anonKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  fs.mkdirSync(AUTH_DIR, { recursive: true });

  const resolvedIds: Record<string, string> = {};

  for (const [role, spec] of Object.entries(TEST_USERS)) {
    // --- Create user (idempotent: if exists, look up by email) ---
    let userId: string;

    const { data: created, error: createErr } = await admin.auth.admin.createUser({
      email: spec.email,
      password: spec.password,
      email_confirm: true,
    });

    if (createErr) {
      if (!createErr.message.toLowerCase().includes("already registered")) {
        throw new Error(`Failed to create ${role} user: ${createErr.message}`);
      }
      // User already exists — look them up
      const { data: list } = await admin.auth.admin.listUsers();
      const existing = list?.users.find((u) => u.email === spec.email);
      if (!existing) throw new Error(`Could not find existing test user ${spec.email}`);
      userId = existing.id;
    } else {
      userId = created.user.id;
    }

    resolvedIds[role] = userId;

    // --- Sign in to get a live session ---
    const { data: signIn, error: signInErr } = await client.auth.signInWithPassword({
      email: spec.email,
      password: spec.password,
    });

    if (signInErr || !signIn.session) {
      throw new Error(`Failed to sign in as ${role} (${spec.email}): ${signInErr?.message}`);
    }

    // --- Write storageState ---
    const storageState = buildStorageState(signIn.session, baseUrl, supabaseUrl);
    const storageFile = path.join(AUTH_DIR, `${role}.json`);
    fs.writeFileSync(storageFile, JSON.stringify(storageState, null, 2));
    console.log(`[playwright] Auth state written: ${storageFile} (user ${userId})`);
  }

  // Write resolved user IDs so seed-d1.ts knows which UUIDs to insert
  const idsFile = path.join(AUTH_DIR, "test-users.json");
  fs.writeFileSync(idsFile, JSON.stringify(resolvedIds, null, 2));
  console.log(`[playwright] Test user IDs written: ${idsFile}`);
  console.log("[playwright] Global setup complete.");
  console.log(
    "[playwright] If this is your first run, also execute:\n" +
    "  npx tsx e2e/seed-d1.ts\n" +
    "to insert the matching D1 records (profiles + subscriptions)."
  );
}

export default globalSetup;

// Self-invoke when run directly (`npx tsx e2e/global-setup.ts`).
// Playwright imports the exported default and calls it itself; this path
// handles the CI step that calls the file directly without the test runner.
const scriptPath = process.argv[1] ?? "";
if (scriptPath.endsWith("global-setup.ts") || scriptPath.endsWith("global-setup.js")) {
  globalSetup().catch((e: unknown) => {
    console.error(e);
    process.exit(1);
  });
}
