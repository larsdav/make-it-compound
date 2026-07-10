/**
 * Wiring regression for src/workers/queue-consumer.ts's Cloudflare-email
 * health counters (2026-07-10 perf audit).
 *
 * `bumpSoftKvCounter` was a racy KV get-then-put (no atomic increment, ~1
 * write/sec/key cap) on the GLOBAL `email_cf_sent:<month>` /
 * `email_cf_failed:<day>` keys — concurrent queue-consumer invocations raced
 * and silently undercounted, weakening the cost-alert cron's health
 * tripwires. Both call sites now go through `bumpOpsCounter`
 * (lib/ops-counters.ts), an atomic D1 UPSERT — the same fix already applied
 * to lib/ai/budget.ts's `ai:calls:<date>` counter (see
 * __tests__/lib/ai/budget.test.ts for the matching pattern there).
 *
 * `sendQueuedEmail` isn't exported (it's deeply gated behind plan-limit /
 * bounce-suppression / daily-cap checks with no public seam), so this pins
 * the wiring at the source level — the same readSource pattern
 * daily-timeouts.test.ts uses for checkD1Sizes's withTimeout wiring.
 */

import { readFileSync } from "fs";
import { join } from "path";

const s = readFileSync(join(process.cwd(), "src/workers/queue-consumer.ts"), "utf8");

it("imports bumpOpsCounter from lib/ops-counters", () => {
  expect(s).toContain('import { bumpOpsCounter } from "@/lib/ops-counters"');
});

it("bumps email_cf_sent via bumpOpsCounter(env.DB_CORE, ...), not the KV soft counter", () => {
  expect(s).toMatch(
    /bumpOpsCounter\(env\.DB_CORE, `email_cf_sent:\$\{new Date\(\)\.toISOString\(\)\.slice\(0, 7\)\}`, 1\)/,
  );
  expect(s).not.toMatch(/bumpSoftKvCounter\(env, `email_cf_sent:/);
});

it("bumps email_cf_failed via bumpOpsCounter(env.DB_CORE, ...), not the KV soft counter", () => {
  expect(s).toMatch(
    /bumpOpsCounter\(env\.DB_CORE, `email_cf_failed:\$\{new Date\(\)\.toISOString\(\)\.slice\(0, 10\)\}`, 1\)/,
  );
  expect(s).not.toMatch(/bumpSoftKvCounter\(env, `email_cf_failed:/);
});

it("both bumpOpsCounter call sites are fire-and-forget (void + .catch) — never block the email send", () => {
  const sentCall = s.match(/void bumpOpsCounter\(env\.DB_CORE, `email_cf_sent:[\s\S]{0,120}?\.catch\(/);
  const failedCall = s.match(/void bumpOpsCounter\(env\.DB_CORE, `email_cf_failed:[\s\S]{0,140}?\.catch\(/);
  expect(sentCall).not.toBeNull();
  expect(failedCall).not.toBeNull();
});

it("bumpSoftKvCounter itself still exists — the per-recipient email_daily:<recipient>:<day> cap is unrelated per-user cardinality, deliberately left on KV", () => {
  expect(s).toMatch(/function bumpSoftKvCounter\(/);
  expect(s).toContain("email_daily:${recipient}:${day}");
});
