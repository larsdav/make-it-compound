/**
 * Render-time AI deferral for mid_month_nudge / winback (2026-07-16
 * Workers-AI cost fix, src/workers/queue-consumer.ts).
 *
 * `queue-consumer.ts` can't be imported directly in jest — it transitively
 * pulls in `jose` (ESM-only, used for the WebSocket JWT auth path), which
 * jest's default transform doesn't handle (see
 * __tests__/src/workers/queue-consumer-ops-counters.test.ts's doc comment
 * for the same constraint). This file follows that same established
 * source-matching pattern to pin the render-time contract:
 *
 *   - `renderEmail`'s `mid_month_nudge` case renders a legacy in-flight
 *     message's pre-generated `subject` UNCHANGED (no regeneration), and
 *     otherwise generates the subject via `generateSubject` (imported from
 *     ./cron/nudge) — i.e. the model call, not the producer.
 *   - `renderEmail`'s `winback` case generates the day-7 observation via
 *     `generateDay7Observation` (imported from ./cron/winback) ONLY when the
 *     message carries `pendingObservation`; a legacy message's `observation`
 *     is otherwise used as-is.
 *   - Both `generateSubject(...)` / `generateDay7Observation(...)` call
 *     sites appear AFTER (later in the file / later at runtime) the
 *     suppression, Resend plan-limit, bounce-suppression, and daily-cap
 *     gates inside `sendQueuedEmail` — a suppressed recipient must never
 *     reach the model call.
 *
 * The PRODUCER side (nudge.ts / winback.ts never touch env.AI, and enqueue
 * the new inputs-only shapes) is pinned behaviorally — those files import
 * cleanly — in nudge-ai-deferral.test.ts and winback-ai-deferral.test.ts.
 */

import { readFileSync } from "fs";
import { join } from "path";

const s = readFileSync(join(process.cwd(), "src/workers/queue-consumer.ts"), "utf8");

it("imports generateSubject + NudgeEnv from ./cron/nudge, and generateDay7Observation + WinbackEnv from ./cron/winback", () => {
  expect(s).toMatch(/import\s*\{\s*runNudgeCron,\s*generateSubject,\s*type NudgeEnv,\s*type BudgetStatus\s*\}\s*from\s*"\.\/cron\/nudge"/);
  expect(s).toMatch(/import\s*\{\s*runWinbackCron,\s*generateDay7Observation,\s*type WinbackEnv\s*\}\s*from\s*"\.\/cron\/winback"/);
});

it("EmailQueueMessage's mid_month_nudge type accepts BOTH the legacy subject-carrying shape and the current inputs-only shape", () => {
  expect(s).toContain(
    '| { type: "mid_month_nudge"; userId: string; subject: string; body: string; unsubToken: string }',
  );
  expect(s).toContain(
    '| { type: "mid_month_nudge"; userId: string; firstName: string; status: BudgetStatus; aiOk: boolean; body: string; unsubToken: string }',
  );
});

it("EmailQueueMessage's winback type carries an optional pendingObservation flag alongside the legacy observation field", () => {
  expect(s).toContain(
    '| { type: "winback"; userId: string; firstName: string; subject: string; stage: "day_1" | "day_7" | "day_30"; observation?: string; pendingObservation?: boolean }',
  );
});

it("renderEmail's mid_month_nudge case renders a legacy subject unchanged, else generates it via generateSubject", () => {
  const caseMatch = s.match(/case "mid_month_nudge": \{([\s\S]*?)\n {4}\}/);
  expect(caseMatch).not.toBeNull();
  const body = caseMatch![1]!;
  expect(body).toMatch(/"subject" in msg\s*\n?\s*\?\s*msg\.subject/);
  expect(body).toMatch(/generateSubject\(env as unknown as NudgeEnv, msg\.firstName, msg\.status, msg\.aiOk\)/);
  // The legacy branch must be a plain passthrough — no model call for it.
  expect(body).not.toMatch(/"subject" in msg\s*\n?\s*\?\s*(await\s+)?generateSubject/);
});

it("renderEmail's winback case only calls generateDay7Observation when the message flags pendingObservation", () => {
  const caseMatch = s.match(/case "winback": \{([\s\S]*?)\n {4}\}\n {4}case/);
  expect(caseMatch).not.toBeNull();
  const body = caseMatch![1]!;
  expect(body).toMatch(
    /const observation = msg\.pendingObservation\s*\n?\s*\?\s*\(await generateDay7Observation\(env as unknown as WinbackEnv, msg\.userId\)\) \?\? undefined\s*\n?\s*:\s*msg\.observation;/,
  );
  // Everything downstream in this case must read the LOCAL `observation`,
  // never `msg.observation` directly — otherwise a pendingObservation
  // message would render the pre-render placeholder instead of the
  // generated text.
  const afterDecl = body.slice(body.indexOf("msg.observation;") + "msg.observation;".length);
  expect(afterDecl).not.toContain("msg.observation");
});

it("the model calls run strictly after sendQueuedEmail's suppression/plan-limit/bounce/daily-cap gates, never before", () => {
  const genSubjectIdx = s.indexOf("await generateSubject(env as unknown as NudgeEnv");
  const genObservationIdx = s.indexOf("await generateDay7Observation(env as unknown as WinbackEnv");
  const suppressIdx = s.indexOf("suppressOutboundMessaging(env.ENVIRONMENT)");
  const planLimitIdx = s.indexOf("emailPlanLimitReached(env)");
  const bounceIdx = s.indexOf("getEmailSuppression(env.KV_CACHE, recipient)");
  const dailyCapIdx = s.indexOf("email_daily:${recipient}:${day}");

  for (const gateIdx of [suppressIdx, planLimitIdx, bounceIdx, dailyCapIdx]) {
    expect(gateIdx).toBeGreaterThan(-1);
  }
  expect(genSubjectIdx).toBeGreaterThan(-1);
  expect(genObservationIdx).toBeGreaterThan(-1);

  for (const gateIdx of [suppressIdx, planLimitIdx, bounceIdx, dailyCapIdx]) {
    expect(genSubjectIdx).toBeGreaterThan(gateIdx);
    expect(genObservationIdx).toBeGreaterThan(gateIdx);
  }
});

it("renderEmail itself is exported (the only public seam for these render cases — sendQueuedEmail stays unexported)", () => {
  expect(s).toMatch(/^export async function renderEmail\(/m);
  expect(s).not.toMatch(/^export async function sendQueuedEmail\(/m);
});
