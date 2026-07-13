/**
 * Regression tests for the 15 bugs fixed in the 2026-05-28 codesweep.
 *
 * Each test pins one specific bug to prevent silent reintroduction. For
 * the SQL-fragment fixes (cron filters, conditional UPDATEs), we read the
 * source file at test time and assert the guard string is present —
 * primitive, but it catches the most likely regression (someone deleting
 * the guard without thinking through why it was there).
 *
 * Behavioral tests are used wherever the bug surface is reachable in a
 * unit-test harness (parallelism, counters, response handling).
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";

function readSource(rel: string): string {
  return readFileSync(join(process.cwd(), rel), "utf8");
}

// ─────────────────────────────────────────────────────────────────────
// #1 — Marketing pages must NOT set `Cache-Control: public` in middleware.
//      (Original bug: a shared cache would let visitors share a nonce.
//       The per-request CSP nonce is back — see lib/csp.ts — but the
//       no-public-cache rule on PORTAL routes remains important for auth
//       correctness regardless of the nonce scheme.)
// ─────────────────────────────────────────────────────────────────────
describe("#1 middleware never public-caches portal HTML responses", () => {
  it("middleware.ts must not set Cache-Control: public, s-maxage on any route", () => {
    const src = readSource("middleware.ts");
    // Must be gone — no route in middleware should set a public shared cache.
    expect(src).not.toMatch(/Cache-Control[^\n]*public,\s*s-maxage/);
    // Nonce has been replaced with SRI — the old applyNonceCsp must be gone.
    expect(src).not.toMatch(/applyNonceCsp/);
    // The replacement applyCsp function must be present.
    expect(src).toMatch(/applyCsp\(/);
  });
});

// ─────────────────────────────────────────────────────────────────────
// #2 — Budget "cover" must move both rows in ONE atomic guarded statement.
//      The earlier two-statement `batch([decrement, increment])` created
//      money on the insufficient-funds race: D1 only rolls a batch back on a
//      statement *error*, and a guarded UPDATE matching zero rows is not an
//      error — so the unconditional credit committed while the guarded debit
//      was a no-op. The fix is a single `UPDATE … CASE … WHERE … AND (SELECT
//      amount_cents …) >= ?` in dbCoverFromCategory, success keyed off
//      `changes === 2`, used by BOTH the Server Action and the API mirror.
// ─────────────────────────────────────────────────────────────────────
describe("#2 budget cover is a single atomic guarded move", () => {
  it("dbCoverFromCategory uses CASE + subquery guard and requires 2 changes", () => {
    const src = readSource("lib/mutations/budgets.ts");
    // Single-statement CASE debit/credit.
    expect(src).toMatch(/SET amount_cents = CASE/);
    // Gated on the source still having the funds at write time.
    expect(src).toMatch(/AND \(SELECT amount_cents FROM budgets WHERE id = \?\) >= \?/);
    // Both rows must change for the move to count.
    expect(src).toMatch(/changes\s*\?\?\s*0\)\s*!==\s*2/);
    // The old unconditional second UPDATE must be gone.
    expect(src).not.toMatch(/amount_cents = amount_cents \+ \?/);
  });

  it("Server Action and API mirror both delegate to dbCoverFromCategory", () => {
    // coverFromCategory lives in the budget domain module since actions.ts was
    // split into ./_actions/* (actions.ts is now just a re-export barrel).
    expect(readSource("app/(app)/_actions/budget.ts")).toMatch(/dbCoverFromCategory\(/);
    expect(readSource("app/api/budget/cover/route.ts")).toMatch(/dbCoverFromCategory\(/);
    // Neither should still carry the old two-statement batch with an
    // unconditional credit.
    expect(readSource("app/api/budget/cover/route.ts")).not.toMatch(/amount_cents = amount_cents \+ \?/);
  });
});

// ─────────────────────────────────────────────────────────────────────
// #3 — Meeting-cadence cron must NOT re-fire every hour while the
//      session is still in the future. The dedup predicate switched
//      from `< next_session_at` to `< datetime(next_session_at, -25h)`.
// ─────────────────────────────────────────────────────────────────────
describe("#3 meeting-cadence cron dedup", () => {
  it("uses a 25-hour window so a stamped row does not re-fire", () => {
    const src = readSource("src/workers/cron/meeting-cadence.ts");
    // strftime(...) instead of bare datetime() so the dedup compares
    // identically-formatted ISO strings on both sides.
    expect(src).toMatch(/next_session_at,\s*'-25 hours'/);
    // And it must NOT use the old buggy `< next_session_at` predicate.
    expect(src).not.toMatch(/last_brief_sent_at < next_session_at\b/);
  });
});

// ─────────────────────────────────────────────────────────────────────
// #4 — nudge cron budget framing must be method-aware. The legacy `budgets`
//      table is only populated for the three-bucket / Plan-Ahead method, so
//      reading it for every method showed PYF / zero-based / envelope /
//      50-30-20 users "$X spent out of your $0 budget" (2026-06-24 bug). The
//      headline figure now comes from the resolved setup's method_data, and
//      the spend SUM stays scoped to the current month.
// ─────────────────────────────────────────────────────────────────────
describe("#4 nudge.ts budget figure is method-aware", () => {
  it("no longer derives the budget figure from the legacy budgets table", () => {
    const src = readSource("src/workers/cron/nudge.ts");
    expect(src).not.toMatch(/FROM budgets WHERE/);
    // Resolves the user's setup (method_data carries each method's figure).
    expect(src).toMatch(/dbGetBudgetSetup/);
  });
  it("still scopes the month-to-date spend SUM to the current month", () => {
    const src = readSource("src/workers/cron/nudge.ts");
    expect(src).toMatch(/amount_cents > 0\$\{spendExcl\.sql\}/);
    expect(src).toMatch(/date >= \?/);
  });
});

// ─────────────────────────────────────────────────────────────────────
// #5 — weekly-score cron must scope budget SUM to the scored month.
// ─────────────────────────────────────────────────────────────────────
describe("#5 weekly-score.ts budget query scopes to month", () => {
  it("budget JOIN query includes `AND b.month = ?`", () => {
    const src = readSource("src/workers/cron/weekly-score.ts");
    expect(src).toMatch(/AND b\.month = \?/);
    // And the per-month variable follows the SCORING WINDOW's month
    // (windowStart is always the 1st — the score month for MTD, the prior
    // month for previous_month basis), not "today" and not all months.
    expect(src).toMatch(/const budgetMonth = window\.windowStart/);
  });
});

// ─────────────────────────────────────────────────────────────────────
// #6 — invoice.payment_succeeded must not resurrect cancelled rows.
// ─────────────────────────────────────────────────────────────────────
describe("#6 Stripe invoice handler excludes cancelled rows", () => {
  it("both subscription tables exclude `status = 'cancelled'` from the flip", () => {
    const src = readSource("app/api/webhooks/paddle/route.ts");
    const matches = src.match(
      /UPDATE (?:coach_subscriptions|subscriptions)[\s\S]*?WHERE billing_subscription_ref = \? AND status NOT IN \('cancelled', 'trialing'\)/g,
    );
    expect(matches).not.toBeNull();
    expect(matches!.length).toBeGreaterThanOrEqual(2);
  });
});

// ─────────────────────────────────────────────────────────────────────
// #7 — loadAllArchivedTransactions must fetch R2 objects in parallel.
// ─────────────────────────────────────────────────────────────────────
describe("#7 archived transactions fetched in parallel", () => {
  it("uses Promise.all over the page's objects", () => {
    const src = readSource("lib/lifecycle/data-export.ts");
    // The parallel map block must exist within loadAllArchivedTransactions.
    // (Since the 2026-07-01 R2 segregation the mapped list is `freshObjects`
    // — the page's objects minus keys already served from the private
    // bucket — but each page must still fetch in parallel.)
    expect(src).toMatch(/await Promise\.all\(freshObjects\.map/);
  });
});

// ─────────────────────────────────────────────────────────────────────
// #8 — revokeAllUserPlaidItems must NOT count dev-path no-ops as revoked.
// ─────────────────────────────────────────────────────────────────────
describe("#8 revokeAllUserPlaidItems separates dev path from real revocation", () => {
  it("RevokeAllResult exposes a `skippedDev` counter", () => {
    const src = readSource("lib/plaid/revoke.ts");
    expect(src).toMatch(/skippedDev:\s*number/);
    // The dev branch must increment skippedDev, NOT revoked.
    expect(src).toMatch(/skippedDev\+\+/);
    // And there must be a loud production-error log when client missing in prod.
    expect(src).toMatch(/prod_revocation_no_client/);
  });
});

// ─────────────────────────────────────────────────────────────────────
// #9 — notify() must route the consumer push through ctx.waitUntil so it
//      survives Worker response teardown. The waitUntil helper itself is
//      tested separately.
// ─────────────────────────────────────────────────────────────────────
describe("#9 notifications push survives request teardown", () => {
  it("notify() wraps pushToConsumer in waitUntil", () => {
    const src = readSource("lib/notifications.ts");
    // No bare `void pushToConsumer(...).catch(...)` allowed.
    expect(src).not.toMatch(/void pushToConsumer\(/);
    // Must use the waitUntil helper.
    expect(src).toMatch(/waitUntil\(\s*pushToConsumer/);
  });

  it("waitUntil helper exists in lib/cf-context", () => {
    const src = readSource("lib/cf-context.ts");
    expect(src).toMatch(/export function waitUntil/);
    expect(src).toMatch(/ctx\.ctx\.waitUntil/);
  });
});

// ─────────────────────────────────────────────────────────────────────
// #10 — month-end boundary must be computed in UTC.
// ─────────────────────────────────────────────────────────────────────
describe("#10 transactions export uses UTC month end", () => {
  it("monthEnd uses Date.UTC(year, mon, 0), not new Date(year, mon, 0)", () => {
    const src = readSource("app/api/transactions/export/route.ts");
    expect(src).toMatch(/Date\.UTC\(year,\s*mon,\s*0\)/);
    // The old buggy local-time construction must be gone.
    expect(src).not.toMatch(/new Date\(year,\s*mon,\s*0\)\.toISOString/);
  });
});

// ─────────────────────────────────────────────────────────────────────
// #11 — CSV export must flip sign correctly: income positive, spend
//       negative. The bug was that `toFixed` already preserves sign,
//       so the prior ternary made every row negative.
// ─────────────────────────────────────────────────────────────────────
describe("#11 CSV export sign convention", () => {
  it("uses absolute value + explicit sign per row", () => {
    const src = readSource("app/api/transactions/export/route.ts");
    // The sign logic now lives in a `signed()` helper (shared by the parent
    // and per-split-leg rows). Assert the helper's shape rather than an inline
    // ternary on t.amount_cents.
    expect(src).toMatch(/Math\.abs\(cents\)/);
    expect(src).toMatch(/cents > 0 \?\s*`-\$\{abs\}`\s*:\s*abs/);
    // The old broken ternary must be gone.
    expect(src).not.toMatch(/t\.amount_cents < 0 \? amount : `-\$\{amount\}`/);
  });

  it("a spend (positive cents) becomes a negative CSV figure and income vice-versa", () => {
    // Pure-function replica of the in-route formatter, to lock the contract.
    const fmt = (amount_cents: number): string => {
      const absAmount = (Math.abs(amount_cents) / 100).toFixed(2);
      return amount_cents > 0 ? `-${absAmount}` : absAmount;
    };
    expect(fmt(500)).toBe("-5.00");      // $5 spend → -5.00
    expect(fmt(-1000)).toBe("10.00");    // $10 income → 10.00
    expect(fmt(0)).toBe("0.00");
  });
});

// ─────────────────────────────────────────────────────────────────────
// #12 — bulk-email must process recipients in bounded-concurrency chunks
//       so a 30-recipient batch can't blow the worker CPU budget.
// ─────────────────────────────────────────────────────────────────────
describe("#12 bulk-email uses bounded concurrency", () => {
  it("source contains a chunked Promise.all loop", () => {
    const src = readSource("lib/coach/bulk-email.ts");
    expect(src).toMatch(/const CHUNK = \d+/);
    expect(src).toMatch(/Promise\.all\(slice\.map/);
    // And the old serial `for (const { member, email } of emails)` outer
    // loop with inline `await trackedSend` must be gone.
    expect(src).not.toMatch(/for \(const \{ member, email \} of emails\)/);
  });
});

// ─────────────────────────────────────────────────────────────────────
// #13 — claimNextExportJob must use a bounded retry loop, not unbounded
//       recursion.
// ─────────────────────────────────────────────────────────────────────
describe("#13 claimNextExportJob is iterative + bounded", () => {
  it("source has MAX_ATTEMPTS guard and no self-recursion", () => {
    const src = readSource("lib/lifecycle/data-export.ts");
    expect(src).toMatch(/MAX_ATTEMPTS/);
    expect(src).toMatch(/for \(let attempt = 0; attempt < MAX_ATTEMPTS/);
    // No tail-recursion call.
    expect(src).not.toMatch(/return claimNextExportJob\(\);/);
  });
});

// ─────────────────────────────────────────────────────────────────────
// #14 — Stripe webhook order: HANDLE → RECORD → MIRROR. The queue send
//       must happen AFTER recordProcessed, not before handle.
// ─────────────────────────────────────────────────────────────────────
describe("#14 Paddle webhook orders the queue mirror after marking processed", () => {
  it("source marks the event processed BEFORE BILLING_QUEUE.send", () => {
    const src = readSource("app/api/webhooks/paddle/route.ts");
    // After the handler switch, the event must be recorded processed, THEN the
    // queue mirror fires (best-effort observer) — never before. (The helper was
    // renamed recordProcessed → markEventProcessed in the Paddle migration; the
    // ordering invariant is unchanged.)
    const recordIdx = src.indexOf("await markEventProcessed(webhookRowId)");
    const sendIdx   = src.indexOf("env.BILLING_QUEUE.send");
    expect(recordIdx).toBeGreaterThan(0);
    expect(sendIdx).toBeGreaterThan(recordIdx);
  });
});

// ─────────────────────────────────────────────────────────────────────
// #15 — archiveOldAuditLogs per-iteration try/catch prevents one bad
//       batch from killing the whole daily cron task.
// ─────────────────────────────────────────────────────────────────────
describe("#15 archiveOldAuditLogs handles per-batch errors", () => {
  it("the audit-log archive loop body is wrapped in try/catch", () => {
    const src = readSource("src/workers/cron/daily.ts");
    // Find the function body and check it has a per-iteration try/catch.
    const fnStart = src.indexOf("async function archiveOldAuditLogs");
    expect(fnStart).toBeGreaterThan(0);
    // Inspect ~3 KB after the function start. The loop head may carry the
    // shared iteration-budget guard (2026-07-10 perf audit) between `{` and
    // `try {` — the invariant under test is only that a per-iteration
    // try/catch exists near the loop head, so allow a short gap.
    const body = src.slice(fnStart, fnStart + 3000);
    expect(body).toMatch(/for \(let i = 0; i < 50; i\+\+\)\s*\{[\s\S]{0,220}?try\s*\{/);
    expect(body).toMatch(/archive_audit_batch_failed/);
  });
});
