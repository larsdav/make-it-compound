/**
 * GET /api/coach/clients/[clientId]/compliance-export?start=YYYY-MM-DD&end=YYYY-MM-DD
 *
 * Returns the data needed to render a coach's compliance PDF:
 *   • Session notes within the window (decrypted server-side)
 *   • Coach access log for the same window
 *
 * Gating:
 *   • Caller must be the owning coach (NOT admin bypass — compliance
 *     exports include encrypted notes that admin can't see anywhere
 *     else; deny here to keep the boundary tight).
 *   • Rate-limited 10 exports/coach/hour.
 *   • Audit-logged with the requested window so we have a record of who
 *     pulled what compliance file.
 *
 * Cache: no-cache, no-store — compliance data must reflect the live DB,
 * never a stale CDN-cached copy.
 */

import { NextResponse, type NextRequest } from "next/server";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { unauthorized, notFound, rateLimited, badRequest, serverError } from "@/lib/api-error";
import { rateLimit } from "@/lib/rate-limit";
import { assertCoachAccess } from "@/lib/coach/access";
import { listSessionNotes } from "@/lib/coach/session-notes";
import { auditAction } from "@/lib/audit";
import { renderHtmlToPdf } from "@/lib/pdf/render";
import { logger } from "@/lib/log";

const log = logger.child({ module: "api.coach.clients.compliance-export" });
import { renderComplianceExportHtml } from "@/lib/pdf/templates";

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

// 2026-02-30 passes the regex; round-trip through Date to reject impossible
// calendar dates that would otherwise silently produce off-by-one windows.
function isRealDate(s: string): boolean {
  if (!DATE_RE.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

export async function GET(
  req: NextRequest,
  ctx: { params: Promise<{ clientId: string }> },
) {
  const user = await getApiUser();
  if (!user) return unauthorized();

  const { clientId } = await ctx.params;
  const access = await assertCoachAccess(user.id, clientId);
  if (!access.ok)         return notFound();
  // Admin bypass cannot see decrypted notes — compliance export must come
  // from the owning coach. Anti-leakage boundary.
  if (access.isAdminBypass) return notFound();

  const rl = rateLimit(`coach-compliance:${user.id}`, 10, 60 * 60 * 1000);
  if (!rl.allowed) return rateLimited(Math.ceil((rl.resetAt - Date.now()) / 1000));

  const url = new URL(req.url);
  const start = url.searchParams.get("start");
  const end   = url.searchParams.get("end");
  if (!start || !end || !isRealDate(start) || !isRealDate(end)) {
    return badRequest("start and end must be valid YYYY-MM-DD dates");
  }
  if (start > end) return badRequest("start must be on or before end");

  const env = await getEnvAsync();

  const [coachRow, clientRow, notesAll, accessRows] = await Promise.all([
    env.DB_CORE
      .prepare("SELECT full_name FROM profiles WHERE id = ? LIMIT 1")
      .bind(user.id)
      .first<{ full_name: string | null }>(),
    env.DB_CORE
      .prepare("SELECT full_name FROM profiles WHERE id = ? LIMIT 1")
      .bind(clientId)
      .first<{ full_name: string | null }>(),
    listSessionNotes(user.id, clientId, { startDate: start, endDate: end, limit: 1000 }),
    env.DB_CORE
      .prepare(
        `SELECT action, created_at, metadata
         FROM coach_access_log
         WHERE coach_id = ? AND customer_id = ?
           AND date(created_at) >= ? AND date(created_at) <= ?
         ORDER BY created_at ASC
         LIMIT 1000`,
      )
      .bind(user.id, clientId, start, end)
      .all<{ action: string; created_at: string; metadata: string | null }>(),
  ]);

  const notes = notesAll.map((n) => ({
    sessionDate: n.session_date,
    createdAt:   n.created_at,
    note:        n.note,
  }));

  const accessLog = (accessRows.results ?? []).map((r) => ({
    action:    r.action,
    createdAt: r.created_at,
    metadata:  r.metadata ? safeJsonParse(r.metadata) : null,
  }));

  void auditAction({
    userId:       user.id,
    action:       "coach.compliance_export",
    resourceType: "client",
    resourceId:   clientId,
    success:      true,
    metadata:     { window_start: start, window_end: end, notes: notes.length, accesses: accessLog.length },
  });

  const html = renderComplianceExportHtml({
    clientName: clientRow?.full_name ?? null,
    coachName:  coachRow?.full_name ?? null,
    rangeStart: start,
    rangeEnd:   end,
    notes,
    accessLog,
  });

  try {
    const pdf = await renderHtmlToPdf(env, html, { format: "Letter" });
    const safeName = (clientRow?.full_name ?? "client").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "client";
    return new NextResponse(pdf as unknown as BodyInit, {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `attachment; filename="compliance-${safeName}-${start}-to-${end}.pdf"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (e) {
    log.error("render_failed", { err: e });
    return serverError("Could not generate PDF.");
  }
}

function safeJsonParse(s: string): Record<string, unknown> | null {
  try {
    const v = JSON.parse(s);
    return typeof v === "object" && v !== null ? (v as Record<string, unknown>) : null;
  } catch { return null; }
}
