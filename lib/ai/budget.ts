/**
 * Global Workers-AI spend circuit breaker.
 *
 * Mirrors the Plaid balance-refresh global-daily-cap pattern
 * ([app/api/plaid/refresh-balance/route.ts]) for AI inference. Every AI
 * feature in the app already has a deterministic fallback, so when the
 * day's estimated AI-call count crosses the configured ceiling we serve
 * those fallbacks instead of calling the model — degrading gracefully
 * rather than burning budget on a runaway loop, retry storm, or
 * prompt-injection-amplified fan-out.
 *
 * Why a call-count (not a $ figure): Workers-AI bills per neuron, which we
 * can't read inline. Call-count is the lever we control and a good enough
 * proxy — the ceiling is set in calls/day and tuned via the env var below.
 *
 * Storage: a single KV counter per UTC day (`ai:calls:<YYYY-MM-DD>`), 25h
 * TTL so it rolls at UTC midnight with a 1h overlap against clock skew.
 * The read-modify-write is non-atomic; concurrent bumps in the same window
 * may undercount slightly but never overcount — acceptable for a soft cap.
 *
 * FAIL-OPEN: if KV is unavailable (local dev, binding race) the guard lets
 * the call through. A cost guard must never take the product down; the
 * worst case without KV is no cap, which is the pre-existing behaviour.
 */

import { logger } from "@/lib/log";
import { writeMetric } from "@/lib/analytics/metric";

const log = logger.child({ module: "ai.budget" });

/** Default daily AI-call ceiling. Override with `AI_DAILY_CALL_CAP`.
 *  10k calls/day ≈ 200k transactions categorized (20/batch) — comfortably
 *  above legitimate load at our MAU, but a real backstop: the prior 50k
 *  default was so high a bad deploy or first-link storm could run ~1M txns/day
 *  of inference before tripping (the breaker WAS the ceiling, not a backstop).
 *  Raise via the env var on a genuine traffic increase. */
const DEFAULT_DAILY_CALL_CAP = 10_000;

/** Default per-user daily ceiling for interactive surfaces (Ask).
 *  Override with `AI_USER_DAILY_CALL_CAP`. Generous for a human asking
 *  questions; stops one user (or one stuck client) consuming a
 *  disproportionate share of the global budget. */
const DEFAULT_USER_DAILY_CALL_CAP = 50;

function utcDateKey(): string {
  return new Date().toISOString().slice(0, 10);
}

function counterKey(): string {
  return `ai:calls:${utcDateKey()}`;
}

function userCounterKey(userId: string): string {
  return `ai:user:${userId}:${utcDateKey()}`;
}

function readEnvNumber(name: string, fallback: number): number {
  const raw = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.[name];
  if (!raw) return fallback;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

function resolveCap(): number {
  return readEnvNumber("AI_DAILY_CALL_CAP", DEFAULT_DAILY_CALL_CAP);
}

function resolveUserCap(): number {
  return readEnvNumber("AI_USER_DAILY_CALL_CAP", DEFAULT_USER_DAILY_CALL_CAP);
}

/** Minimal KV surface — accepts the real binding or the dev shim shape. */
interface KvLike {
  get(key: string): Promise<string | null>;
  put(key: string, value: string, opts?: { expirationTtl?: number }): Promise<void>;
}

function kvFromEnv(env: unknown): KvLike | undefined {
  const kv = (env as { KV_CACHE?: KvLike } | null | undefined)?.KV_CACHE;
  return kv && typeof kv.get === "function" ? kv : undefined;
}

/**
 * Returns true when the daily AI-call ceiling has already been reached.
 * Fails open (returns false) when KV is unavailable.
 */
export async function aiBudgetExhausted(env: unknown): Promise<boolean> {
  const kv = kvFromEnv(env);
  if (!kv) return false; // fail-open
  try {
    const current = parseInt((await kv.get(counterKey())) ?? "0", 10) || 0;
    const cap = resolveCap();
    const exhausted = current >= cap;
    log.info("ai_budget_check", { current, cap, exhausted });
    return exhausted;
  } catch (err) {
    log.warn("budget_check_failed", { err });
    return false; // fail-open
  }
}

/**
 * Increment the day's AI-call counter. Call AFTER a real model call fires.
 * Best-effort — a failed bump never throws into the caller.
 */
export async function recordAiCalls(env: unknown, count = 1): Promise<void> {
  const kv = kvFromEnv(env);
  if (!kv) return;
  try {
    const key = counterKey();
    const next = (parseInt((await kv.get(key)) ?? "0", 10) || 0) + count;
    await kv.put(key, String(next), { expirationTtl: 25 * 60 * 60 });
    log.info("ai_calls_recorded", { count, dailyTotal: next });
  } catch (err) {
    log.warn("budget_record_failed", { err });
  }
}

/**
 * Run an AI-backed operation under the global daily budget.
 *
 *   const text = await withAiBudget(env, "nudge", () => callModel(), () => templated());
 *
 * - If the budget is exhausted: skips `run`, returns `fallback()` (no model call).
 * - Otherwise: records the projected call count, then runs `run`. If `run`
 *   throws, the error propagates — callers keep their existing try/catch.
 *
 * `calls` is how many model invocations `run` makes (categorize fans out
 * into per-batch calls; default 1 for single-call features).
 */
export async function withAiBudget<T>(
  env:      unknown,
  feature:  string,
  run:      () => Promise<T>,
  fallback: () => T,
  calls    = 1,
): Promise<T> {
  if (await aiBudgetExhausted(env)) {
    log.warn("budget_exhausted_fallback", { feature, cap: resolveCap() });
    writeMetric(env as { ANALYTICS?: import("@cloudflare/workers-types").AnalyticsEngineDataset; ENVIRONMENT?: string }, "ai.budget_exhausted", { label1: feature });
    return fallback();
  }
  await recordAiCalls(env, calls);
  writeMetric(env as { ANALYTICS?: import("@cloudflare/workers-types").AnalyticsEngineDataset; ENVIRONMENT?: string }, "ai.calls", { value: calls, label1: feature });
  return run();
}

/**
 * Returns true when the per-user daily AI-call ceiling has been reached.
 * Used by interactive per-user surfaces (Ask) so one user can't consume a
 * disproportionate share of the global budget. Counter is
 * `ai:user:<userId>:<YYYY-MM-DD>`, cap `AI_USER_DAILY_CALL_CAP` (default 50).
 * Same non-atomic soft-cap + FAIL-OPEN semantics as the global breaker.
 */
export async function userBudgetExhausted(env: unknown, userId: string): Promise<boolean> {
  const kv = kvFromEnv(env);
  if (!kv) return false; // fail-open
  try {
    const current = parseInt((await kv.get(userCounterKey(userId))) ?? "0", 10) || 0;
    const cap = resolveUserCap();
    const exhausted = current >= cap;
    if (exhausted) log.info("ai_user_budget_exhausted", { userId, current, cap });
    return exhausted;
  } catch (err) {
    log.warn("user_budget_check_failed", { err });
    return false; // fail-open
  }
}

/**
 * Increment the user's daily AI-call counter. Call AFTER a real model call
 * fires. Best-effort — a failed bump never throws into the caller.
 */
export async function recordUserCall(env: unknown, userId: string): Promise<void> {
  const kv = kvFromEnv(env);
  if (!kv) return;
  try {
    const key = userCounterKey(userId);
    const next = (parseInt((await kv.get(key)) ?? "0", 10) || 0) + 1;
    await kv.put(key, String(next), { expirationTtl: 25 * 60 * 60 });
  } catch (err) {
    log.warn("user_budget_record_failed", { err });
  }
}

/**
 * Run an interactive AI-backed operation under BOTH the global daily budget
 * and the caller's per-user daily gate.
 *
 *   const answer = await withUserBudget(env, "ask", userId, () => callModel(), () => canned());
 *
 * - Global cap reached → `fallback()`, metric `ai.budget_exhausted`.
 * - Per-user cap reached → `fallback()`, metric `ai.user_budget_exhausted`.
 * - Otherwise: records both counters, then runs. Errors from `run` propagate.
 */
export async function withUserBudget<T>(
  env:      unknown,
  feature:  string,
  userId:   string,
  run:      () => Promise<T>,
  fallback: () => T,
): Promise<T> {
  type MetricEnv = { ANALYTICS?: import("@cloudflare/workers-types").AnalyticsEngineDataset; ENVIRONMENT?: string };
  if (await aiBudgetExhausted(env)) {
    log.warn("budget_exhausted_fallback", { feature, cap: resolveCap() });
    writeMetric(env as MetricEnv, "ai.budget_exhausted", { label1: feature });
    return fallback();
  }
  if (await userBudgetExhausted(env, userId)) {
    log.warn("user_budget_exhausted_fallback", { feature, cap: resolveUserCap() });
    writeMetric(env as MetricEnv, "ai.user_budget_exhausted", { label1: feature });
    return fallback();
  }
  await recordAiCalls(env, 1);
  await recordUserCall(env, userId);
  writeMetric(env as MetricEnv, "ai.calls", { value: 1, label1: feature });
  return run();
}
