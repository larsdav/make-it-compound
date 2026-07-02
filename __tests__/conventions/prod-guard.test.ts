/**
 * Conventions test 1 (from NOTIF-1's fix section,
 * docs/production-readiness-audit-2026-07-01.md):
 *
 * "Prod-guard is opt-in, not enforced (NOTIF-1/2). Every outbound sender must
 * funnel through trackedSend/sendQueuedEmail; the two direct-fetch senders
 * prove the guard is bypassable. Add a grep-based conventions test that fails
 * CI if any api.resend.com fetch or push dispatch exists outside the guarded
 * helpers (exempting the two admin-only alert senders)."
 *
 * NOTIF-1 itself: `src/workers/cron/meeting-cadence.ts`'s `sendBriefEmail`
 * POSTs directly to api.resend.com with NO suppressOutboundMessaging() check
 * — a deployed DEV worker would email real coaches real client data. This
 * test is the CI backstop for that class of bug, not a one-off patch for
 * that one file.
 *
 * Scope, exactly as directed: a direct `api.resend.com` fetch, or an FCM/push
 * dispatch, OUTSIDE the guarded helpers. Two independent signals:
 *
 *   (a) RESEND — a literal `"https://api.resend.com` (or the bare host
 *       `api.resend.com`) appearing in a `fetch(` call.
 *   (b) PUSH — a literal FCM messaging endpoint (`fcm.googleapis.com`) inside
 *       a `fetch(` call, OR a direct call to the low-level, UNGUARDED-by-
 *       themselves push primitives `sendWebPush(`/`fanoutWebPush(` (both
 *       exported from lib/push/ and confirmed, by reading them, to do the
 *       HTTP POST with no suppressOutboundMessaging check of their own —
 *       every caller is individually responsible for gating, which is
 *       exactly the "opt-in, not enforced" pattern this test exists to catch).
 *       Calling the ALREADY-GUARDED `dispatchPushIfTokens` (which DOES
 *       self-check the guard — see lib/notifications/push.ts) is fine and is
 *       not flagged; it's the point of entry the exemptions below rely on.
 *
 * Allowed exemptions (ONLY — matches the task's fix-section wording exactly):
 *   - lib/email.ts                      — trackedSend itself (the RESEND guard's
 *                                         one legitimate implementation).
 *   - src/workers/queue-consumer.ts     — sendQueuedEmail, the consumer's
 *                                         queued-email sender (self-guards
 *                                         with suppressOutboundMessaging at
 *                                         its own top — confirmed by reading it).
 *   - src/workers/cron/alert-email.ts   — admin-only alert sender (sends to
 *                                         ADMIN_ALERT_EMAIL only, never a user).
 *   - src/workers/cron/audit-integrity.ts — admin-only tamper-alert sender,
 *                                         routes through alert-email.ts.
 *   - lib/notifications/push.ts         — the ONE legitimate FCM dispatch
 *                                         implementation; self-guards with
 *                                         suppressOutboundMessaging (confirmed
 *                                         by reading it) and exposes
 *                                         dispatchPushIfTokens as the safe
 *                                         entry point every other push caller
 *                                         should use instead of the raw
 *                                         primitives.
 *
 * IMPORTANT (per this session's instructions): `src/workers/cron/meeting-cadence.ts`
 * and `app/(app)/_actions/coach.ts` are being fixed by ANOTHER agent RIGHT NOW
 * (NOTIF-1 / NOTIF-2). They are NOT in the exemption list above and must never
 * be added to it — if this test currently fails because of them, that is
 * CORRECT (they are still bypassing the guard as of when this suite was
 * written). Once the other agent's fix lands (guarding the call, or removing
 * it), this test goes green on its own with NO changes needed here. Do not
 * "fix" a red run by widening the exemption list — only by the underlying
 * file actually being guarded.
 *
 * UPDATE (checked again near the end of this session, per instructions):
 * meeting-cadence.ts's fix landed (`sendBriefEmail` now checks
 * `suppressOutboundMessaging(env.ENVIRONMENT)` near the top of the function,
 * returning `true` early so `last_brief_sent_at` still stamps — exactly the
 * audit's suggested fix). Confirmed this test recognizes the fix WITHOUT any
 * change needed here (see fileCallsTheGuard below — it checks whether the
 * FILE calls the guard anywhere, not a hardcoded per-file allowlist, so a
 * real fix in that file turns it green automatically). `app/(app)/_actions/coach.ts`
 * (NOTIF-2) was resolved a different way — the file no longer contains an
 * unguarded fetch at all (checked directly; the exported action either
 * routes through a guarded sender now or was removed).
 *
 * ── An ADDITIONAL, previously-undocumented gap this test surfaced ──────────
 * Writing this test found a THIRD bypass, not named in the audit and not
 * being fixed by any other agent this session (both files carry the
 * session's ORIGINAL, un-touched mtime, unlike meeting-cadence.ts /
 * lib/notifications.ts which are actively being edited concurrently):
 *
 *   `lib/push/fanout.ts`'s `fanoutWebPush()` calls the raw Web Push sender
 *   `sendWebPush()` (lib/push/web-push.ts) with NO suppressOutboundMessaging
 *   check anywhere in the call chain — confirmed by reading fanoutWebPush's
 *   OWN doc comment: "Gating is upstream: lib/notifications.notify() applies
 *   the user's in-app notification preference BEFORE it posts here... We do
 *   not re-check prefs." That comment covers notification PREFERENCES, not
 *   the prod/dev environment guard — and indeed no caller adds that guard
 *   either: `src/workers/push-delivery.ts`'s `maybeWebPush()` calls
 *   `fanoutWebPush()` directly with no suppress check, while its sibling
 *   `maybeNativePush()` in the SAME file correctly routes through the
 *   self-guarding `dispatchPushIfTokens`. So a deployed DEV worker's
 *   Web-Push fan-out (bill reminders, digests, anomaly alerts, etc.) can
 *   send real browser push notifications to real users — the same failure
 *   mode NOTIF-1 documents for email, just on the Web Push channel instead.
 *
 * This is deliberately left UN-exempted and FAILING (this session may only
 * edit files under __tests__/, so the actual fix — adding a
 * suppressOutboundMessaging(env.ENVIRONMENT) check inside fanoutWebPush, or
 * at both its call sites — is out of scope here). Do not paper over it by
 * adding lib/push/fanout.ts or src/workers/push-delivery.ts to EXEMPT_FILES;
 * that would defeat the entire point of this test. Report it as a new,
 * separate finding (adjacent to NOTIF-1) for a human/another agent to fix.
 */
import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";

const REPO_ROOT = join(__dirname, "..", "..");
const SCAN_DIRS = ["app", "lib", "src"];

// Exactly the exemptions named in the audit's NOTIF-1 fix section — do not
// add to this list without the same level of justification documented above
// (and never to silence a real, still-open finding like meeting-cadence.ts).
const EXEMPT_FILES = new Set<string>([
  "lib/email.ts",
  "src/workers/queue-consumer.ts",
  "src/workers/cron/alert-email.ts",
  "src/workers/cron/audit-integrity.ts",
  "lib/notifications/push.ts",
]);

/** Recursively list every .ts/.tsx file under a directory, skipping
 *  node_modules / test files (this convention governs application code, not
 *  the tests that verify it) and non-source noise. */
function listSourceFiles(dir: string): string[] {
  const out: string[] = [];
  let entries: import("node:fs").Dirent[];
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "node_modules" || entry.name.startsWith(".")) continue;
      out.push(...listSourceFiles(full));
    } else if (/\.(ts|tsx)$/.test(entry.name) && !/\.test\.(ts|tsx)$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

/** Strip `//` and `/* ... *\/` comments so a comment merely MENTIONING
 *  "api.resend.com" or "sendWebPush(" (as this very test file's own doc
 *  comment does, and as several source files' explanatory comments do — e.g.
 *  meeting-cadence.ts's fix-in-progress notes) never counts as a violation.
 *  Deliberately simple (no string-literal-aware exclusion) — good enough for
 *  this codebase's actual comment style, and erring toward UNDER-matching a
 *  comment as code is safe here (worst case: a real violation embedded
 *  inside what looks like a comment, which is not a pattern this codebase
 *  uses — every real call site found during investigation was live code, not
 *  commented out). */
function stripComments(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .split("\n")
    .map((line) => {
      // Avoid stripping a `//` inside a URL string like "https://..." — only
      // treat `//` as a comment starter when NOT immediately preceded by `:`.
      const match = line.match(/(?<!:)\/\//);
      return match ? line.slice(0, match.index) : line;
    })
    .join("\n");
}

interface Violation {
  file: string;
  line: number;
  snippet: string;
  signal: "resend-fetch" | "fcm-fetch" | "push-primitive-call";
}

/**
 * True if `code` (already comment-stripped) calls `suppressOutboundMessaging(`
 * as a real function call anywhere — not just imports it or mentions it in a
 * doc comment (comments are already stripped before this runs). A per-line
 * grep can't do true control-flow analysis (confirm the guard's early-return
 * actually dominates the fetch call below it), but this codebase's own
 * established idiom — confirmed in BOTH the pre-existing
 * src/workers/queue-consumer.ts sendQueuedEmail AND the newly-fixed
 * src/workers/cron/meeting-cadence.ts sendBriefEmail — is "check the guard
 * near the top of the same function, return/no-op early, do the real fetch
 * later in that same function." Requiring the guard to be CALLED somewhere
 * in the same file is a meaningfully stronger signal than nothing, matches
 * what a grep-based (not AST-based) conventions test can realistically do,
 * and is exactly what correctly turned meeting-cadence.ts green the moment
 * its fix landed without this test needing any change.
 */
function fileCallsTheGuard(code: string): boolean {
  return /\bsuppressOutboundMessaging\s*\(/.test(code);
}

function scanFile(absPath: string): Violation[] {
  const relPath = relative(REPO_ROOT, absPath).replace(/\\/g, "/");
  const raw = readFileSync(absPath, "utf8");
  const code = stripComments(raw);
  if (fileCallsTheGuard(code)) return []; // guarded somewhere in this file — trust it, per the module doc above.

  const lines = code.split("\n");
  const violations: Violation[] = [];

  lines.forEach((line, i) => {
    if (/api\.resend\.com/.test(line)) {
      violations.push({ file: relPath, line: i + 1, snippet: line.trim(), signal: "resend-fetch" });
    }
    if (/fcm\.googleapis\.com/.test(line)) {
      violations.push({ file: relPath, line: i + 1, snippet: line.trim(), signal: "fcm-fetch" });
    }
    // Direct calls to the low-level push primitives (not their definitions —
    // `export async function sendWebPush(` / `export async function fanoutWebPush(`
    // are the implementations lib/notifications/push.ts is exempt for
    // wrapping; a CALL site elsewhere is what this rule targets).
    if (/\bsendWebPush\s*\(/.test(line) && !/^export\s+async\s+function\s+sendWebPush/.test(line.trim())) {
      violations.push({ file: relPath, line: i + 1, snippet: line.trim(), signal: "push-primitive-call" });
    }
    if (/\bfanoutWebPush\s*\(/.test(line) && !/^export\s+async\s+function\s+fanoutWebPush/.test(line.trim())) {
      violations.push({ file: relPath, line: i + 1, snippet: line.trim(), signal: "push-primitive-call" });
    }
  });

  return violations;
}

describe("prod-guard convention — every outbound Resend/FCM/push dispatch is guarded", () => {
  it("no file outside the allowed exemptions makes a direct api.resend.com fetch or FCM/push dispatch", () => {
    const allFiles = SCAN_DIRS.flatMap((d) => listSourceFiles(join(REPO_ROOT, d)));
    expect(allFiles.length).toBeGreaterThan(100); // sanity floor — catches an accidental empty scan

    const violations = allFiles
      .flatMap((f) => scanFile(f))
      .filter((v) => !EXEMPT_FILES.has(v.file));

    if (violations.length > 0) {
      const formatted = violations
        .map((v) => `  [${v.signal}] ${v.file}:${v.line}  ${v.snippet}`)
        .join("\n");
       
      console.error(
        `\nprod-guard violations found outside the allowed exemption list:\n${formatted}\n\n` +
          `If this includes src/workers/cron/meeting-cadence.ts or app/(app)/_actions/coach.ts, ` +
          `that is EXPECTED as of when this test was written (NOTIF-1/NOTIF-2 — another agent is ` +
          `fixing them concurrently). Do NOT add them to EXEMPT_FILES; wait for the guard to land.`,
      );
    }
    expect(violations).toEqual([]);
  });

  it("the exemption list contains only the audit-approved files (nothing silently widened)", () => {
    // Locks the exemption set itself so a future edit can't quietly exempt a
    // sixth file without deliberately updating this test (and, implicitly,
    // re-justifying it against the audit's fix-section wording).
    expect([...EXEMPT_FILES].sort()).toEqual(
      [
        "lib/email.ts",
        "lib/notifications/push.ts",
        "src/workers/cron/alert-email.ts",
        "src/workers/cron/audit-integrity.ts",
        "src/workers/queue-consumer.ts",
      ].sort(),
    );
  });
});
