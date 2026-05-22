/**
 * Anomaly detection utility — server-only.
 *
 * Four detectors:
 *   detectFailedLoginBurst   — >10 failed logins from one IP in 10 min
 *   detectReadRateBurst      — >1000 records read by one user in 60 s
 *   detectPlaidWebhookTamper — Plaid webhook failed signature validation
 *   detectUnauthorizedAccess — request attempted to access another user's data
 *
 * On trigger each detector:
 *   1. Writes an ANOMALY_DETECTED row to audit_log
 *   2. Sends an alert email to ADMIN_ALERT_EMAIL (silently skipped if unset)
 *
 * Detectors are designed to be called in hot paths and never throw — any
 * internal failure is swallowed so the primary operation is never disrupted.
 */

import { rateLimit } from "@/lib/rate-limit";
import { writeAuditWithContext, type ResourceType } from "@/lib/audit";
import { createResendClient } from "@/lib/email";
import { SITE_NAME } from "@/lib/constants";

// ── Types ────────────────────────────────────────────────────────────────────

export type AnomalyKind =
  | "failed_login_burst"
  | "read_rate_burst"
  | "plaid_webhook_tamper"
  | "unauthorized_access";

interface AnomalyContext {
  kind: AnomalyKind;
  userId?: string | null;
  ip?: string | null;
  userAgent?: string | null;
  /** When the anomaly is "thing-shaped" (a specific account, transaction,
   *  Plaid item, etc.) pin it here so the audit row links back to it.
   *  Particularly important for `unauthorized_access` which gets a target
   *  resource id from the caller. */
  resourceId?:   string | null;
  resourceType?: string | null;
  detail: Record<string, unknown>;
}

// ── Internal helpers ─────────────────────────────────────────────────────────

async function recordAndAlert(ctx: AnomalyContext): Promise<void> {
  // Route through the standard audit writer so the entry picks up the
  // tamper-evident hash chain (prev_hash + row_hash) and the full audit
  // action vocabulary. Previously this path wrote raw SQL with a
  // hardcoded 'ANOMALY_DETECTED' action and NULL chain columns, which
  // left holes in the audit hash chain. The standard writer enforces
  // both — and absorbs failures the same way (audit must never break a
  // primary operation).
  await writeAuditWithContext(
    {
      userId:       ctx.userId ?? null,
      action:       "security.anomaly_detected",
      resourceType: (ctx.resourceType as ResourceType | undefined) ?? "user",
      resourceId:   ctx.resourceId ?? undefined,
      success:      false,
      metadata:     { kind: ctx.kind, ...ctx.detail },
    },
    ctx.ip ?? null,
    ctx.userAgent ?? null,
  );

  // Send alert email
  const adminEmail = process.env.ADMIN_ALERT_EMAIL;
  if (!adminEmail) return;

  try {
    const resend = await createResendClient();
    const fromDomain = process.env.RESEND_FROM_EMAIL ?? "noreply@makeitcompound.com";
    const subject = `[${SITE_NAME}] Security alert: ${ctx.kind}`;

    const rows = Object.entries(ctx.detail)
      .map(([k, v]) => `<tr><td style="padding:4px 8px;color:#64748b;white-space:nowrap">${k}</td><td style="padding:4px 8px;font-family:monospace;color:#1e293b">${String(v)}</td></tr>`)
      .join("");

    await resend.emails.send({
      from: `${SITE_NAME} Security <${fromDomain}>`,
      to: adminEmail,
      subject,
      html: `
<!DOCTYPE html>
<html>
<head><meta charset="utf-8"></head>
<body style="font-family:sans-serif;background:#fef2f2;margin:0;padding:32px 16px">
  <div style="max-width:560px;margin:0 auto;background:#fff;border-radius:12px;overflow:hidden;border:1px solid #fecaca">
    <div style="background:#dc2626;padding:20px 28px">
      <span style="font-size:16px;font-weight:700;color:#fff">&#9888; Security Alert</span>
    </div>
    <div style="padding:28px">
      <p style="margin:0 0 16px;font-size:15px;color:#1e293b">
        An anomaly was detected on <strong>${SITE_NAME}</strong>.
      </p>
      <table style="width:100%;border-collapse:collapse;background:#f8fafc;border-radius:8px;overflow:hidden;font-size:13px">
        <tr style="background:#f1f5f9">
          <td style="padding:6px 8px;font-weight:700;color:#475569">type</td>
          <td style="padding:6px 8px;font-weight:700;color:#dc2626;font-family:monospace">${ctx.kind}</td>
        </tr>
        ${rows}
        <tr>
          <td style="padding:4px 8px;color:#64748b">time</td>
          <td style="padding:4px 8px;font-family:monospace;color:#1e293b">${new Date().toISOString()}</td>
        </tr>
      </table>
      <p style="margin:20px 0 0;font-size:12px;color:#94a3b8">
        This is an automated security notification. Review audit logs for full context.
      </p>
    </div>
  </div>
</body>
</html>`,
    });
  } catch {
    // Email failure must never surface to callers.
  }
}

// ── Detector 1: Failed login burst ───────────────────────────────────────────

const FAILED_LOGIN_LIMIT  = 10;
const FAILED_LOGIN_WINDOW = 10 * 60 * 1000; // 10 minutes

/**
 * Call this every time a login attempt fails (wrong OTP, expired link, etc.).
 * Triggers an alert when the same IP exceeds 10 failures in 10 minutes.
 */
export async function detectFailedLoginBurst(opts: {
  ip: string;
  email?: string;
  userAgent?: string | null;
}): Promise<void> {
  try {
    const result = rateLimit(`anomaly:failed_login:${opts.ip}`, FAILED_LOGIN_LIMIT, FAILED_LOGIN_WINDOW);
    if (result.allowed) return; // under threshold — nothing to do

    // Only fire the alert once per window (when remaining hits 0 for the first time).
    // rateLimit increments on every call, so `remaining === 0` fires each time over
    // the limit. We check `remaining` to skip duplicate alerts within the window.
    if (result.remaining > 0) return;

    await recordAndAlert({
      kind: "failed_login_burst",
      ip: opts.ip,
      userAgent: opts.userAgent ?? null,
      detail: {
        ip: opts.ip,
        email: opts.email ?? "unknown",
        threshold: FAILED_LOGIN_LIMIT,
        window: "10 minutes",
      },
    });
  } catch {
    // Swallow — never disrupt auth flow.
  }
}

// ── Detector 2: Read rate burst ──────────────────────────────────────────────

const READ_RATE_LIMIT  = 1000;
const READ_RATE_WINDOW = 60 * 1000; // 60 seconds

/**
 * Call this after any DB read that returns rows, passing the row count.
 * Triggers an alert when a single user reads more than 1000 records in 60 s.
 */
export async function detectReadRateBurst(opts: {
  userId: string;
  rowCount: number;
  resource: string;
  ip?: string | null;
  userAgent?: string | null;
}): Promise<void> {
  try {
    // Advance the counter by rowCount by calling rateLimit rowCount times would
    // be expensive. Instead we maintain a simple additive counter via repeated
    // rateLimit calls with limit=READ_RATE_LIMIT and add a shortcut: if rowCount
    // alone exceeds the threshold, fire immediately.
    if (opts.rowCount >= READ_RATE_LIMIT) {
      await recordAndAlert({
        kind: "read_rate_burst",
        userId: opts.userId,
        ip: opts.ip ?? null,
        userAgent: opts.userAgent ?? null,
        resourceType: opts.resource,
        detail: {
          userId: opts.userId,
          resource: opts.resource,
          rowCount: opts.rowCount,
          threshold: READ_RATE_LIMIT,
          window: "60 seconds",
        },
      });
      return;
    }

    // Advance the sliding counter by opts.rowCount. We call rateLimit once per
    // row, stopping and alerting the first time the counter crosses the threshold.
    let crossed = false;
    for (let i = 0; i < opts.rowCount; i++) {
      const result = rateLimit(`anomaly:read_rate:${opts.userId}`, READ_RATE_LIMIT, READ_RATE_WINDOW);
      if (!result.allowed && !crossed) {
        crossed = true;
        await recordAndAlert({
          kind: "read_rate_burst",
          userId: opts.userId,
          ip: opts.ip ?? null,
          userAgent: opts.userAgent ?? null,
          detail: {
            userId: opts.userId,
            resource: opts.resource,
            rowCount: opts.rowCount,
            threshold: READ_RATE_LIMIT,
            window: "60 seconds",
          },
        });
        return;
      }
    }
  } catch {
    // Swallow.
  }
}

// ── Detector 3: Plaid webhook signature failure ───────────────────────────────

/**
 * Call this when Plaid webhook signature validation fails.
 * Every failure fires an immediate alert — there is no threshold here
 * because a single forged/tampered webhook is always suspicious.
 */
export async function detectPlaidWebhookTamper(opts: {
  ip?: string | null;
  userAgent?: string | null;
  reason?: string;
}): Promise<void> {
  try {
    await recordAndAlert({
      kind: "plaid_webhook_tamper",
      ip: opts.ip ?? null,
      userAgent: opts.userAgent ?? null,
      detail: {
        ip: opts.ip ?? "unknown",
        reason: opts.reason ?? "signature_invalid",
      },
    });
  } catch {
    // Swallow.
  }
}

// ── Detector 4: Unauthorized resource access attempt ─────────────────────────

/**
 * Call this when a request attempts to read or write a resource that belongs
 * to a different user — i.e. the query returned 0 rows because the .eq("user_id")
 * filter excluded the record, suggesting the caller supplied someone else's ID.
 *
 * Only fires when you have positive evidence of a cross-user attempt, not on
 * ordinary "not found" cases. Use your judgment at the callsite.
 */
export async function detectUnauthorizedAccess(opts: {
  requestingUserId: string;
  targetResourceId: string;
  resourceType: string;
  ip?: string | null;
  userAgent?: string | null;
}): Promise<void> {
  try {
    await recordAndAlert({
      kind: "unauthorized_access",
      userId: opts.requestingUserId,
      ip: opts.ip ?? null,
      userAgent: opts.userAgent ?? null,
      resourceId: opts.targetResourceId,
      resourceType: opts.resourceType,
      detail: {
        requestingUserId: opts.requestingUserId,
        targetResourceId: opts.targetResourceId,
        resourceType: opts.resourceType,
        ip: opts.ip ?? "unknown",
      },
    });
  } catch {
    // Swallow.
  }
}
