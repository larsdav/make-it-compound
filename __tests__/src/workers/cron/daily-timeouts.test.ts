/**
 * Daily-cron external-call timeout wiring (audit 2026-07-01 WORK-3/WORK-5).
 *
 * checkD1Sizes issues one CF-API fetch per database SERIALLY, and it runs
 * BEFORE the rest of the daily batch — a single hung request without a
 * timeout stalls the whole 02:00 cron. checkD1Sizes/fetchD1Size are private
 * (the module's public surface is runDailyCron), so this guards the wiring at
 * the source level — the same readSource pattern as bug-regression /
 * email-conventions.
 */

import { readFileSync } from "fs";
import { join } from "path";

const s = readFileSync(join(process.cwd(), "src/workers/cron/daily.ts"), "utf8");

it("wraps the CF-API D1 size fetch in withTimeout", () => {
  expect(s).toContain('import { withTimeout } from "@/lib/resilience"');
  // The api.cloudflare.com fetch inside fetchD1Size must go through withTimeout.
  expect(s).toMatch(/withTimeout\(\s*\(\)\s*=>\s*fetch\(\s*`https:\/\/api\.cloudflare\.com/);
  // And no bare (untimed) CF-API fetch remains anywhere in the file.
  expect(s).not.toMatch(/await fetch\(\s*`https:\/\/api\.cloudflare\.com/);
});
