/**
 * Audit-log integrity control — runs inside the daily cron on the consumer
 * worker.
 *
 * SOC 2 (CC7.x / audit-log integrity): the audit_log carries a tamper-evident
 * hash chain (lib/audit.ts — prev_hash / row_hash). A control that's never
 * exercised produces no evidence, so this task re-verifies the chain every
 * day and alerts the admin if any row fails to reconcile (silent deletion or
 * in-place edit of a historical row breaks the chain on every descendant).
 *
 * Why it's separate from cost-alerts: cost alerts dedup to once-per-month per
 * (metric, threshold). A tamper signal must NOT be silenced for a month — it
 * re-alerts once per day (KV-deduped on the date) until the chain is clean
 * again, so an investigator keeps getting nagged until it's resolved.
 *
 * The verification is read-only. Each run walks a SLICE of the 90-day D1 hot
 * window — keyset-paginated by (created_at, id) — bounded by two per-run
 * caps (PAGE_SIZE per D1 query, MAX_ROWS total). A per-run row ceiling alone
 * used to mean the scan restarted from cursor="" (oldest row) EVERY run: once
 * the hot window grew past MAX_ROWS (roughly ~555 audit rows/day), the run
 * always re-verified the same oldest slice and the newest days were NEVER
 * chain-checked. The scan cursor is now persisted in KV across runs
 * (2026-07-10 perf audit) — a run resumes exactly where the previous one
 * stopped, and once a full lap reaches the end of the window the cursor
 * wraps back to the start, so coverage cycles through the ENTIRE window over
 * multiple days instead of stalling on the oldest slice forever. When the
 * ceiling truncates a run before it reaches the end of the window, the
 * `audit_chain_scan_truncated` alert now reads as a per-cycle-lag signal
 * (today's slice didn't finish the lap, not "the newest rows are
 * permanently unverified") rather than a coverage dead end. The result is
 * also stashed in KV for the /admin dashboard.
 */

import type { D1Database, KVNamespace, R2Bucket } from "@cloudflare/workers-types";
import {
  AUDIT_CHAIN_COLUMNS,
  verifyAuditChainRows,
  readRecentAnchors,
  verifyAuditAnchors,
  writeAuditAnchor,
  type AuditChainRow,
  type AnchorBreak,
} from "@/lib/audit";
import { logger } from "@/lib/log";
import {
  sendViaCloudflare,
  type CloudflareEmailSender,
} from "@/lib/email/cloudflare-send";

const log = logger.child({ module: "cron.audit-integrity" });

export interface AuditIntegrityEnv {
  DB_AUDIT:           D1Database;
  KV_CACHE:           KVNamespace;
  /** Dedicated, object-locked (indefinite-retention) bucket holding the
   *  external chain-head anchors — SEPARATE from the general deletable `R2`
   *  bucket so the anchors are immutable AND account-deletion can still erase
   *  user objects. Optional: anchoring is skipped (in-DB chain check still
   *  runs) when the binding is absent (e.g. dev). */
  R2_AUDIT?:          R2Bucket;
  RESEND_API_KEY?:    string;
  ADMIN_ALERT_EMAIL?: string;
  /** Cloudflare Email Sending — preferred provider for this alert (free to
   *  the verified admin address); Resend is the fallback. */
  EMAIL_SEND?:        CloudflareEmailSender;
}

// audit_log is archived at 90 days (AUDIT_RETENTION_DAYS), so the D1 hot
// window is the last ~90 days; the KV-persisted cursor (see the file header)
// walks it in (created_at, id) order across as many runs as it takes to
// complete a lap. Two safety bounds keep one cron invocation from blowing
// the worker's CPU/memory budget:
//   • PAGE_SIZE — rows per D1 query (keeps each result set small).
//   • MAX_ROWS  — hard ceiling on rows accumulated + hashed per run. When a
//     run's slice hits this ceiling before reaching the end of the window,
//     it fires a COVERAGE alert (windowComplete:false) — a per-cycle-lag
//     signal, not a permanent gap, since the NEXT run resumes from the
//     persisted cursor instead of restarting at the oldest row. Raising the
//     ceiling shortens how many days a lap takes for a given hot-window size.
const PAGE_SIZE = 5_000;
const MAX_ROWS  = 50_000;

/** KV key for the cross-run keyset cursor (see the file header). Value is
 *  `"<created_at> <id>"`, or absent/empty for "start of window". */
const CURSOR_KV_KEY = "audit:integrity_cursor";
/** Bounds how long an idle cursor lingers in KV. Every clean daily run
 *  overwrites it well inside this window; this only guards against an
 *  abandoned cursor surviving indefinitely if the cron is ever retired. */
const CURSOR_TTL_SECONDS = 60 * 60 * 24 * 120;

interface StoredCursor { createdAt: string; id: string }

async function loadCursor(kv: KVNamespace): Promise<StoredCursor> {
  try {
    const raw = await kv.get(CURSOR_KV_KEY);
    if (!raw) return { createdAt: "", id: "" };
    const [createdAt = "", id = ""] = raw.split(" ");
    return { createdAt, id };
  } catch (err) {
    log.warn("cursor_read_failed", { err });
    return { createdAt: "", id: "" };
  }
}

async function saveCursor(kv: KVNamespace, cursor: StoredCursor): Promise<void> {
  await kv
    .put(CURSOR_KV_KEY, `${cursor.createdAt} ${cursor.id}`, { expirationTtl: CURSOR_TTL_SECONDS })
    .catch((err) => log.warn("cursor_write_failed", { err }));
}

export async function checkAuditChainIntegrity(
  env: AuditIntegrityEnv,
  opts: { maxRows?: number; pageSize?: number } = {},
): Promise<void> {
  const maxRows  = opts.maxRows  ?? MAX_ROWS;
  const pageSize = opts.pageSize ?? PAGE_SIZE;
  try {
    // Keyset-paginate a SLICE of the hot window in (created_at, id) order,
    // resuming from the cursor persisted by the previous run (empty/missing
    // = start of window). The id tiebreak makes the cursor a stable total
    // order even when many rows share a created_at; verifyAuditChainRows is
    // order-independent (it validates membership in a branching DAG, and
    // explicitly trusts the FIRST row's prev_hash as a window boundary — the
    // same mechanism that already tolerates the 90-day archive cutoff), so a
    // resumed slice verifies exactly as soundly as a from-scratch scan.
    const results: AuditChainRow[] = [];
    const startCursor = await loadCursor(env.KV_CACHE);
    let cursorCreatedAt = startCursor.createdAt;
    let cursorId        = startCursor.id;
    let truncated       = false;
    for (;;) {
      const remaining = maxRows - results.length;
      if (remaining <= 0) break;
      const limit = Math.min(pageSize, remaining);
      const { results: page = [] } = await env.DB_AUDIT
        .prepare(
          `SELECT ${AUDIT_CHAIN_COLUMNS}
             FROM audit_log
            WHERE row_hash IS NOT NULL
              AND (created_at > ?1 OR (created_at = ?1 AND id > ?2))
            ORDER BY created_at ASC, id ASC
            LIMIT ?3`,
        )
        .bind(cursorCreatedAt, cursorId, limit)
        .all<AuditChainRow>();
      results.push(...page);
      if (page.length < limit) break; // reached the end of the hot window
      const last = page[page.length - 1]!;
      cursorCreatedAt = last.created_at;
      cursorId        = last.id;
      if (results.length >= maxRows) {
        // Hit the per-run ceiling — is there at least one more row beyond it?
        // If so the most-RECENT rows go unverified this run (coverage gap).
        const more = await env.DB_AUDIT
          .prepare(
            `SELECT 1 AS x FROM audit_log
              WHERE row_hash IS NOT NULL
                AND (created_at > ?1 OR (created_at = ?1 AND id > ?2))
              LIMIT 1`,
          )
          .bind(cursorCreatedAt, cursorId)
          .first<{ x: number }>();
        truncated = more != null;
        break;
      }
    }

    // Persist the cursor for the NEXT run: truncated (hit the ceiling before
    // reaching the end of the window) → resume exactly where this run
    // stopped, so the backlog drains forward through the window over
    // subsequent days instead of re-verifying the same slice every run.
    // Reached the end of the window (not truncated) → wrap to the start so
    // the next lap re-covers the whole window again (a completed lap; not
    // just "caught up once").
    await saveCursor(
      env.KV_CACHE,
      truncated ? { createdAt: cursorCreatedAt, id: cursorId } : { createdAt: "", id: "" },
    );

    const { ok: chainOk, broken } = await verifyAuditChainRows(results);
    const checkedAt = new Date().toISOString();
    const dateUtc = checkedAt.slice(0, 10);

    // External anchor verification — detects a whole-DB rewrite that the in-DB
    // chain check alone CANNOT (a rewrite re-chains consistently, but its hashes
    // won't match the externally-pinned historical heads). Best-effort: a
    // missing R2 binding / read error degrades to the in-DB check only.
    let anchorBroken: AnchorBreak[] = [];
    if (env.R2_AUDIT) {
      try {
        const anchors = await readRecentAnchors(env.R2_AUDIT, 14);
        anchorBroken = (await verifyAuditAnchors(env.DB_AUDIT, anchors)).broken;
      } catch (err) {
        log.warn("anchor_verify_failed", { err });
      }
    }

    const ok = chainOk && anchorBroken.length === 0;

    // Stash for the admin dashboard (36h TTL — survives one missed cron).
    await env.KV_CACHE
      .put(
        "metrics:auditChainIntegrity",
        JSON.stringify({ ok, brokenCount: broken.length, anchorBrokenCount: anchorBroken.length, scanned: results.length, windowComplete: !truncated, checkedAt }),
        { expirationTtl: 60 * 60 * 36 },
      )
      .catch((err) => log.warn("kv_put_integrity_failed", { err }));

    if (!ok) {
      log.error("audit_chain_broken", { brokenCount: broken.length, anchorBroken, sample: broken.slice(0, 20) });

      // Re-alert at most once per day while broken (don't spam every cron tick,
      // don't silence for a month either).
      const dedupKey = `audit:integrity_alert:${dateUtc}`;
      const alreadyAlerted = await env.KV_CACHE.get(dedupKey).catch(() => null);
      if (!alreadyAlerted) {
        await sendIntegrityAlert(env, broken, results.length, anchorBroken);
        await env.KV_CACHE
          .put(dedupKey, "1", { expirationTtl: 60 * 60 * 25 })
          .catch(() => undefined);
      }
    } else {
      log.info("audit_chain_ok", { scanned: results.length, windowComplete: !truncated, anchors: env.R2_AUDIT ? "verified" : "skipped" });
    }

    // Coverage alert — the scan hit the per-run row ceiling before reaching the
    // end of the hot window, so the most-RECENT audit rows were NOT chain-
    // verified this run. This is a control-COVERAGE failure, distinct from a
    // tamper signal (the scanned portion may be perfectly intact), so it uses
    // its own copy + dedup key. Re-alert at most once per day until coverage is
    // restored (raise MAX_ROWS or move to a multi-day cursor).
    if (truncated) {
      log.error("audit_chain_scan_truncated", { scanned: results.length, maxRows });
      const coverageKey = `audit:coverage_alert:${dateUtc}`;
      const alreadyWarned = await env.KV_CACHE.get(coverageKey).catch(() => null);
      if (!alreadyWarned) {
        await sendScanCoverageAlert(env, results.length, maxRows).catch((err) =>
          log.warn("coverage_alert_send_failed", { err }),
        );
        await env.KV_CACHE
          .put(coverageKey, "1", { expirationTtl: 60 * 60 * 25 })
          .catch(() => undefined);
      }
    }

    // Record today's anchor LAST — after verification — so the pinned head
    // reflects the post-check state. Best-effort; never throw out of the cron.
    if (env.R2_AUDIT) {
      try {
        await writeAuditAnchor(env.DB_AUDIT, env.R2_AUDIT, dateUtc, checkedAt);
      } catch (err) {
        log.warn("anchor_write_failed", { err });
      }
    }
  } catch (err) {
    log.error("audit_integrity_check_failed", { err });
  }
}

async function sendIntegrityAlert(
  env:          AuditIntegrityEnv,
  broken:       string[],
  scanned:      number,
  anchorBroken: AnchorBreak[] = [],
): Promise<void> {
  const sample = broken.slice(0, 20).map((id) => `<li><code>${id}</code></li>`).join("");
  // An anchor break is the more severe signal — it means a head we pinned
  // EXTERNALLY (R2) no longer resolves in the DB, i.e. a whole-DB rewrite that
  // the in-DB chain alone would have accepted.
  const anchorSection = anchorBroken.length > 0
    ? `<h3 style="color:#7f1d1d;margin-top:20px">External anchors broken (${anchorBroken.length}) — possible whole-DB rewrite</h3>` +
      `<p>An externally-pinned chain head no longer resolves against compound-audit. This is a STRONGER tamper signal than an in-DB chain break — the DB may have been re-written wholesale.</p>` +
      `<ul>${anchorBroken.slice(0, 20).map((b) => `<li><code>${b.date}</code> — ${b.reason}</li>`).join("")}</ul>`
    : "";
  const chainCount = broken.length;
  const subject = anchorBroken.length > 0
    ? `[SECURITY] Audit-log ANCHOR check FAILED — possible DB rewrite (${anchorBroken.length})`
    : `[SECURITY] Audit-log integrity check FAILED — ${chainCount} broken row(s)`;
  const html =
    `<div style="font-family:system-ui,sans-serif;max-width:560px;margin:0 auto;padding:24px">` +
    `<h2 style="color:#b91c1c">Audit-log integrity check failed</h2>` +
    (chainCount > 0
      ? `<p><strong>${chainCount}</strong> of <strong>${scanned}</strong> scanned audit_log rows did not reconcile against the in-DB hash chain (a historical row was deleted or edited in place).</p><p>First broken row id(s):</p><ul>${sample}</ul>`
      : `<p>The in-DB hash chain re-verified cleanly, but an external anchor failed — see below.</p>`) +
    anchorSection +
    `<p style="font-size:12px;color:#94a3b8;margin-top:24px;border-top:1px solid #e2e8f0;padding-top:12px">Sent by the daily audit-integrity cron. Re-alerts once per day until clean. Preserve evidence before any remediation — see SECURITY.md §4.</p>` +
    `</div>`;

  await deliverAlertEmail(env, subject, html);
}

/**
 * Shared alert delivery: Cloudflare first (free to the verified admin address),
 * Resend fallback — a SEV-1 tamper/coverage signal must survive either provider
 * being down. No-ops (with a warning) when no provider or ADMIN_ALERT_EMAIL is
 * configured.
 */
async function deliverAlertEmail(
  env:     AuditIntegrityEnv,
  subject: string,
  html:    string,
): Promise<void> {
  if (!env.ADMIN_ALERT_EMAIL || (!env.RESEND_API_KEY && !env.EMAIL_SEND)) {
    log.warn("integrity_alert_skipped", { reason: "missing email provider or ADMIN_ALERT_EMAIL" });
    return;
  }
  if (env.EMAIL_SEND) {
    try {
      await sendViaCloudflare(env.EMAIL_SEND, { to: env.ADMIN_ALERT_EMAIL, subject, html });
      return;
    } catch (err) {
      log.warn("cf_send_failed_falling_back_to_resend", { err });
    }
  }
  if (!env.RESEND_API_KEY) {
    throw new Error("Audit alert failed: Cloudflare send failed and RESEND_API_KEY is unset");
  }
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization:  `Bearer ${env.RESEND_API_KEY}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      from:    "Compound <hello@makeitcompound.com>",
      to:      [env.ADMIN_ALERT_EMAIL],
      subject,
      html,
    }),
  });
  if (!res.ok) {
    throw new Error(`Resend failed ${res.status}: ${await res.text()}`);
  }
}

/**
 * Coverage alert — today's scan could not reach the end of the hot window
 * (hit the per-run MAX_ROWS ceiling). Distinct from a tamper alert: the
 * scanned rows may be perfectly intact; this flags that the daily lap over
 * the whole window hasn't finished yet.
 *
 * 2026-07-10 perf audit: this used to mean "the newest rows are
 * PERMANENTLY unverified" (the scan always restarted from the oldest row).
 * Now the cursor persists across runs (see the file header), so a
 * truncated run resumes from exactly this point next time — this alert is a
 * per-cycle-lag signal (the current lap over the window isn't done yet),
 * not a coverage dead end. It keeps firing (re-alerting once per day) for
 * as many days as the lap takes; that's expected for a large backlog and
 * self-resolves once the cursor wraps at the end of a completed lap.
 */
async function sendScanCoverageAlert(
  env:     AuditIntegrityEnv,
  scanned: number,
  maxRows: number,
): Promise<void> {
  const subject = `[SECURITY] Audit-log integrity scan INCOMPLETE — ${scanned} rows verified, lap not finished`;
  const html =
    `<div style="font-family:system-ui,sans-serif;max-width:560px;margin:0 auto;padding:24px">` +
    `<h2 style="color:#b45309">Audit-log integrity scan did not finish a full lap of the hot window</h2>` +
    `<p>Today's chain check verified <strong>${scanned}</strong> rows (its per-run ceiling of <strong>${maxRows}</strong>) but did not reach the end of the 90-day hot window. The scan resumes from exactly this point on the next run — the backlog drains forward, but coverage lags behind the newest rows until the current lap finishes.</p>` +
    `<p>This is a coverage gap, not (yet) a tamper signal — the scanned rows may be perfectly intact. If this keeps firing for many consecutive days, audit_log's growth may have outpaced the per-run ceiling (MAX_ROWS) — consider raising it.</p>` +
    `<p style="font-size:12px;color:#94a3b8;margin-top:24px;border-top:1px solid #e2e8f0;padding-top:12px">Sent by the daily audit-integrity cron. Re-alerts once per day until the current lap completes.</p>` +
    `</div>`;
  await deliverAlertEmail(env, subject, html);
}
