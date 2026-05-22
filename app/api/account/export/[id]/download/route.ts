/**
 * GET /api/account/export/[id]/download
 *
 * Streams a completed data export file from R2 back to the user.
 *
 *  - Requires the caller to be signed in AND own the export row.
 *  - 404 (not 403) on missing/foreign rows so the endpoint can't be
 *    enumerated to discover other users' export ids.
 *  - 410 Gone when the link is older than the TTL (default 7 days from
 *    completed_at). Forces the user to request a fresh export rather
 *    than silently serving a stale dump.
 *  - Audit logs every successful download so an investigator can see who
 *    fetched what.
 */

import { NextResponse, type NextRequest } from "next/server";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { auditAction } from "@/lib/audit";

const TTL_MS = 7 * 24 * 60 * 60 * 1000;

export async function GET(
  _req: NextRequest,
  ctx: { params: Promise<{ id: string }> },
) {
  const { id } = await ctx.params;
  const user = await getApiUser();
  if (!user) {
    // 401, not 404 — we want the browser to surface the sign-in flow.
    return NextResponse.json({ error: "Sign in to download" }, { status: 401 });
  }

  const env = await getEnvAsync();
  const row = await env.DB_CORE
    .prepare(
      `SELECT id, user_id, format, status, completed_at, file_url, file_size_bytes
       FROM data_exports
       WHERE id = ? AND user_id = ? LIMIT 1`,
    )
    .bind(id, user.id)
    .first<{
      id:              string;
      user_id:         string;
      format:          "json" | "csv";
      status:          string;
      completed_at:    string | null;
      file_url:        string | null;
      file_size_bytes: number | null;
    }>();

  // Not your row OR row doesn't exist — 404 to prevent enumeration.
  if (!row) return new NextResponse(null, { status: 404 });

  if (row.status !== "completed" || !row.file_url || !row.completed_at) {
    return NextResponse.json(
      { error: "Export is not ready yet." },
      { status: 409 },
    );
  }

  // TTL check — completed_at + 7 days.
  const completedMs = new Date(row.completed_at).getTime();
  if (Date.now() - completedMs > TTL_MS) {
    return NextResponse.json(
      { error: "This download link has expired. Request a new export from your settings." },
      { status: 410 },
    );
  }

  const obj = await env.R2.get(row.file_url);
  if (!obj) {
    // R2 object missing — the file_url is correct but the bytes are gone.
    // Shouldn't happen unless a lifecycle rule removed them earlier than TTL.
    return NextResponse.json(
      { error: "The export file is no longer available. Request a new export." },
      { status: 410 },
    );
  }

  void auditAction({
    userId:       user.id,
    action:       "data_export.downloaded",
    resourceType: "data_export",
    resourceId:   row.id,
    success:      true,
    metadata:     { format: row.format, size: row.file_size_bytes },
  });

  const filename = `make-it-compound-export.${row.format}`;
  // Cast — Workers' ReadableStream type and the DOM type are structurally
  // identical at runtime but TS sees them as distinct generic instantiations.
  return new NextResponse(obj.body as unknown as ReadableStream<Uint8Array>, {
    status: 200,
    headers: {
      "Content-Type":        row.format === "json" ? "application/json" : "text/csv",
      "Content-Disposition": `attachment; filename="${filename}"`,
      "Cache-Control":       "private, no-store",
      ...(row.file_size_bytes ? { "Content-Length": String(row.file_size_bytes) } : {}),
    },
  });
}
