/**
 * Shared first-touch user provisioning for D1.
 *
 * A newly-authenticated user needs a `profiles` row (the parent that
 * `active_sessions`, `subscriptions`, categories, etc. all FK to) and a
 * free-trial subscription before anything else can be written for them. The
 * old Supabase setup created the profile via a Postgres trigger on
 * `auth.users` insert; D1 has no such trigger, so we provision explicitly.
 *
 * Both auth transports MUST run this:
 *   • Web — the magic-link callback (`completePostAuth`, lib/auth/post-login.ts).
 *   • Mobile — clients authenticate directly against Supabase and never hit
 *     the web callback, so the boot endpoint (`/api/mobile/boot`) calls this.
 *
 * Without it a mobile-first signup has a Supabase auth user but no `profiles`
 * row, and the first write that FKs to `profiles(id)` — `recordSignIn`
 * inserting into `active_sessions` — fails with `FOREIGN KEY constraint
 * failed`, while the missing subscription leaves the gate at "block" (the
 * 2026-06-17 mobile-signup incident).
 *
 * Idempotent: the profile insert is INSERT OR IGNORE, `ensureSubscription`
 * no-ops when a row already exists, and the seeds are existence-checked — safe
 * to call on every login (web) or every boot (mobile).
 */

import type { CompoundEnv } from "@/lib/db/env";
import { logger } from "@/lib/log";

const log = logger.child({ module: "auth.bootstrap" });

export interface BootstrapResult {
  /** True only when THIS call inserted the profile row (first touch). */
  profileCreated: boolean;
}

/**
 * Idempotently ensure the profile row + free-trial subscription exist for a
 * just-authenticated user.
 *
 * @param opts.seedDefaultsOnCreate When true, seed the default category +
 *   merchant-rule lists on first creation. Mobile passes true (it has no other
 *   seed point). Web passes false because `completePostAuth` seeds on EVERY
 *   login by design (re-seeds undismissed defaults via the dismissed_default_rules
 *   tombstone) — duplicating it here would double-seed the first login.
 */
export async function ensureUserBootstrap(
  env: Pick<CompoundEnv, "DB_CORE"> & Partial<Pick<CompoundEnv, "KV_CACHE" | "ANALYTICS">>,
  user: { id: string; email: string | null },
  opts: { seedDefaultsOnCreate?: boolean } = {},
): Promise<BootstrapResult> {
  const unsubToken = Array.from(
    crypto.getRandomValues(new Uint8Array(24)),
  ).map((b) => b.toString(16).padStart(2, "0")).join("");

  const insert = await env.DB_CORE
    .prepare(
      "INSERT OR IGNORE INTO profiles (id, email, role, onboarding_step, unsubscribe_token) VALUES (?, ?, 'customer', 0, ?)",
    )
    .bind(user.id, user.email ?? null, unsubToken)
    .run();
  const profileCreated = (insert.meta?.changes ?? 0) > 0;

  if (profileCreated && opts.seedDefaultsOnCreate) {
    // Rules seed AFTER categories so they can resolve category ids by name.
    try {
      const { seedDefaultCategories } = await import("@/lib/onboarding/default-categories");
      await seedDefaultCategories(user.id, env.DB_CORE);
      const { seedDefaultCategoryRules } = await import("@/lib/onboarding/default-category-rules");
      await seedDefaultCategoryRules(user.id, env.DB_CORE);
      // No category-cache bust here: this path only runs on brand-new profile
      // creation, so nothing could have cached a list yet. The post-login seed
      // (which has full env) busts the "landed before seed shipped" case.
    } catch (err) {
      log.error("seed_defaults_failed", { userId: user.id, err });
    }
  }

  // Local card-free trial (restored 2026-07-07; removed during the 2026-06-24
  // card-required era): create the TRIAL_DAYS trialing row when the user has
  // none. Paddle Prices carry no trial anymore — checkout charges immediately,
  // and its webhook overwrites this row via ON CONFLICT(user_id). Idempotent:
  // an existing row of ANY status is never touched, so a cancelled/expired
  // user can't re-trial. Failure here must never break login — the gate then
  // routes the user to billing and the next login/boot retries.
  try {
    const { ensureSubscription } = await import("@/lib/subscription");
    const trialCreated = await ensureSubscription(env, user.id);
    if (trialCreated) {
      try {
        const { track } = await import("@/lib/analytics/track");
        track(env, "trial_started", { userId: user.id, metadata: { surface: "local_bootstrap" } });
      } catch { /* analytics is best-effort */ }
    }
  } catch (err) {
    log.error("ensure_subscription_failed", { userId: user.id, err });
  }

  return { profileCreated };
}
