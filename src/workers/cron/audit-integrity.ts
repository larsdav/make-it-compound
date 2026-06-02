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
 * The verification is read-only and bounded (MAX_ROWS) so it never blows the
 * worker CPU budget. The result is also stashed in KV for the /admin dashboard.
 */

import type { D1Database, KVNamespace } from "@cloudflare/workers-types";
import { AUDIT_CHAIN_COLUMNS, verifyAuditChainRows, type AuditChainRow } from "@/lib/audit";
import { logger } from "@/lib/log";

const log = logger.child({ module: "cron.audit-integrity" });

export interface AuditIntegrityEnv {
  DB_AUDIT:           D1Database;
  KV_CACHE:           KVNamespace;
  RESEND_API_KEY?:    string;
  ADMIN_ALERT_EMAIL?: string;
}

// Bounded scan. audit_log is archived at 90 days, so this verifies the hot
// window oldest-first (chain validation must start from the window boundary).
const MAX_ROWS = 10_000;

export async function checkAuditChainIntegrity(env: AuditIntegrityEnv): Promise<void> {
  try {
    const { results = [] } = await env.DB_AUDIT
      .prepare(
        `SELECT ${AUDIT_CHAIN_COLUMNS}
         FROM audit_log
         WHERE row_hash IS NOT NULL
         ORDER BY created_at ASC
         LIMIT ?`,
      )
      .bind(MAX_ROWS)
      .all<AuditChainRow>();

    const { ok, broken } = await verifyAuditChainRows(results);
    const checkedAt = new Date().toISOString();

    // Stash for the admin dashboard (36h TTL — survives one missed cron).
    await env.KV_CACHE
      .put(
        "metrics:auditChainIntegrity",
        JSON.stringify({ ok, brokenCount: broken.length, scanned: results.length, checkedAt }),
        { expirationTtl: 60 * 60 * 36 },
      )
      .catch((err) => log.warn("kv_put_integrity_failed", { err }));

    if (ok) {
      log.info("audit_chain_ok", { scanned: results.length });
      return;
    }

    log.error("audit_chain_broken", { brokenCount: broken.length, sample: broken.slice(0, 20) });

    // Re-alert at most once per day while broken (don't spam every cron tick,
    // don't silence for a month either).
    const dedupKey = `audit:integrity_alert:${checkedAt.slice(0, 10)}`;
    const alreadyAlerted = await env.KV_CACHE.get(dedupKey).catch(() => null);
    if (!alreadyAlerted) {
      await sendIntegrityAlert(env, broken, results.length);
      await env.KV_CACHE
        .put(dedupKey, "1", { expirationTtl: 60 * 60 * 25 })
        .catch(() => undefined);
    }
  } catch (err) {
    log.error("audit_integrity_check_failed", { err });
  }
}

async function sendIntegrityAlert(
  env:     AuditIntegrityEnv,
  broken:  string[],
  scanned: number,
): Promise<void> {
  if (!env.RESEND_API_KEY || !env.ADMIN_ALERT_EMAIL) {
    log.warn("integrity_alert_skipped", { reason: "missing RESEND_API_KEY or ADMIN_ALERT_EMAIL" });
    return;
  }
  const sample = broken.slice(0, 20).map((id) => `<li><code>${id}</code></li>`).join("");
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization:  `Bearer ${env.RESEND_API_KEY}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      from:    "Compound <hello@makeitcompound.com>",
      to:      [env.ADMIN_ALERT_EMAIL],
      subject: `[SECURITY] Audit-log integrity check FAILED — ${broken.length} broken row(s)`,
      html:
        `<div style="font-family:system-ui,sans-serif;max-width:560px;margin:0 auto;padding:24px">` +
        `<h2 style="color:#b91c1c">Audit-log hash chain failed verification</h2>` +
        `<p><strong>${broken.length}</strong> of <strong>${scanned}</strong> scanned audit_log rows did not reconcile against the tamper-evident hash chain. This means a historical row was deleted or edited in place — investigate immediately.</p>` +
        `<p>First broken row id(s):</p><ul>${sample}</ul>` +
        `<p style="font-size:12px;color:#94a3b8;margin-top:24px;border-top:1px solid #e2e8f0;padding-top:12px">Sent by the daily audit-integrity cron. Re-alerts once per day until the chain is clean. Preserve evidence before any remediation — see SECURITY.md §4.</p>` +
        `</div>`,
    }),
  });
  if (!res.ok) {
    throw new Error(`Resend failed ${res.status}: ${await res.text()}`);
  }
}
