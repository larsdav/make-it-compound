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
 * Storage (2026-07-10 — moved off KV): the GLOBAL counter
 * (`ai:calls:<YYYY-MM-DD>`) lives in the D1 `ops_counters` table
 * (lib/ops-counters.ts, DB_CORE) behind a single-statement atomic UPSERT.
 * KV's get-then-put was non-atomic and caps sustained writes at ~1/sec/key,
 * so concurrent bumps from every AI surface (21+ call sites sharing this ONE
 * global key, incl. the inline Plaid-sync categorization loop firing from
 * queue-consumer concurrency) silently undercounted — quietly weakening the
 * very breaker the counter feeds. The PER-USER counter
 * (`ai:user:<userId>:<YYYY-MM-DD>`) stays on KV: cardinality is per-user, so
 * it never contends the way one shared global key does.
 *
 * FAIL-OPEN: if the backing store is unavailable (D1 for the global counter,
 * KV for the per-user one — local dev, binding race) the guard lets the call
 * through. A cost guard must never take the product down; the worst case
 * without the store is no cap, which is the pre-existing behaviour.
 */

import { logger } from "@/lib/log";
import { writeMetric } from "@/lib/analytics/metric";
import { bumpOpsCounter, readOpsCounter } from "@/lib/ops-counters";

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

const AI_DISABLED_VALUES = new Set(["false", "0", "no", "off"]);

/**
 * Master AI kill switch (`AI_ENABLED`). Default ON: only an EXPLICIT falsey
 * value ("false"/"0"/"no"/"off") disables — unset/typo = enabled (mirrors
 * COACH_PAYMENTS_ENABLED's default-on pattern). When off,
 * `aiBudgetExhausted` reports the budget as permanently exhausted, so every
 * AI surface — all of which sit behind the breaker (specs/ai-features.md) —
 * serves its deterministic fallback with zero model calls and zero counter
 * bumps. Set "false" on the dev workers so deployed dev never bills
 * Workers-AI inference; flip per-env in wrangler[.consumer].jsonc (no code
 * change). Read from the env binding first (the consumer worker surfaces
 * vars on `env`, not process.env), then process.env (main worker / local).
 */
export function aiDisabled(env: unknown): boolean {
  const fromBinding = (env as { AI_ENABLED?: string } | null | undefined)?.AI_ENABLED;
  const raw = fromBinding
    ?? (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.AI_ENABLED;
  return typeof raw === "string" && AI_DISABLED_VALUES.has(raw.trim().toLowerCase());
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

/** Minimal D1 surface for the GLOBAL counter — accepts the real DB_CORE
 *  binding or a structurally-compatible test double. */
function dbFromEnv(env: unknown): D1Database | undefined {
  const db = (env as { DB_CORE?: D1Database } | null | undefined)?.DB_CORE;
  return db && typeof db.prepare === "function" ? db : undefined;
}

/**
 * Returns true when the daily AI-call ceiling has already been reached,
 * or when AI is disabled outright via `AI_ENABLED` (see aiDisabled).
 * Fails open (returns false) when DB_CORE is unavailable.
 */
export async function aiBudgetExhausted(env: unknown): Promise<boolean> {
  // Kill switch first — must win even when DB_CORE is absent (local dev),
  // where the breaker below would otherwise fail open.
  if (aiDisabled(env)) {
    log.info("ai_disabled_skip", {});
    return true;
  }
  const db = dbFromEnv(env);
  if (!db) return false; // fail-open
  try {
    const current = await readOpsCounter(db, counterKey());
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
 * Best-effort — a failed bump never throws into the caller. A single atomic
 * `INSERT ... ON CONFLICT DO UPDATE` (bumpOpsCounter) — no get-then-put, so
 * concurrent callers can no longer race and undercount.
 */
export async function recordAiCalls(env: unknown, count = 1): Promise<void> {
  const db = dbFromEnv(env);
  if (!db) return;
  try {
    await bumpOpsCounter(db, counterKey(), count);
    log.info("ai_calls_recorded", { count });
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
