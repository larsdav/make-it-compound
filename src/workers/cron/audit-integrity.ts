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
        JSON.stringify({ ok, brokenCount: broken.length, anchorBrokenCount: anchorBroken.length, scanned: results.length, checkedAt }),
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
      log.info("audit_chain_ok", { scanned: results.length, anchors: env.R2_AUDIT ? "verified" : "skipped" });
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
  if (!env.ADMIN_ALERT_EMAIL || (!env.RESEND_API_KEY && !env.EMAIL_SEND)) {
    log.warn("integrity_alert_skipped", { reason: "missing email provider or ADMIN_ALERT_EMAIL" });
    return;
  }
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

  // Cloudflare first (free to the verified admin address), Resend fallback —
  // a SEV-1 tamper signal must survive either provider being down.
  if (env.EMAIL_SEND) {
    try {
      await sendViaCloudflare(env.EMAIL_SEND, {
        to: env.ADMIN_ALERT_EMAIL,
        subject,
        html,
      });
      return;
    } catch (err) {
      log.warn("cf_send_failed_falling_back_to_resend", { err });
    }
  }
  if (!env.RESEND_API_KEY) {
    throw new Error("Integrity alert failed: Cloudflare send failed and RESEND_API_KEY is unset");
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
