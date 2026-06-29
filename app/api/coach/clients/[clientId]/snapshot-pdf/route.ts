/**
 * POST /api/coach/clients/[clientId]/snapshot-pdf
 *
 * Body: serialized snapshot data already rendered to the coach on
 * /coach/clients/[id]. Server re-checks coach access on every call, then
 * pipes the payload to Browser Rendering.
 *
 * Why accept the data instead of re-querying: the snapshot mirrors what
 * the coach already sees on screen; re-querying duplicates ~80 lines of
 * cross-DB join logic. The coach can only see the page if access is
 * valid; the PDF mirrors that view.
 */

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { unauthorized, notFound, serverError, badRequest } from "@/lib/api-error";
import { assertCoachAccess, logCoachAccess } from "@/lib/coach/access";
import { auditAction } from "@/lib/audit";
import { renderHtmlToPdf } from "@/lib/pdf/render";
import { renderClientSnapshotHtml } from "@/lib/pdf/templates";
import { getBrandingForCoach } from "@/lib/coach/branding";
import { getCoachSubscriptionState } from "@/lib/coach/billing";
import { logger } from "@/lib/log";

const log = logger.child({ module: "api.coach.clients.snapshot-pdf" });

const SnapshotSchema = z.object({
  clientName:         z.string().min(1).max(200),
  totalAssetsCents:   z.number().int().min(-100_000_000_00).max(100_000_000_00),
  totalDebtCents:     z.number().int().min(0).max(100_000_000_00),
  totalBudgetedCents: z.number().int().min(0).max(100_000_000_00),
  accounts: z.array(z.object({
    name:         z.string().max(200),
    subtype:      z.string().max(40),
    balanceCents: z.number().int().min(-100_000_000_00).max(100_000_000_00),
  })).max(200),
  goals: z.array(z.object({
    name:         z.string().max(200),
    emoji:        z.string().max(8).nullable(),
    currentCents: z.number().int(),
    targetCents:  z.number().int(),
    pct:          z.number().min(0).max(10_000),
    onTrack:      z.boolean().nullable(),
  })).max(200),
  // Last 6 months of income vs expense (oldest → newest), mirroring the
  // on-screen trend. Optional so older clients still validate.
  spendingTrend: z.array(z.object({
    month:   z.string().regex(/^\d{4}-\d{2}$/),
    income:  z.number().int(),
    expense: z.number().int(),
  })).max(24).optional().default([]),
});

export async function POST(
  req: NextRequest,
  ctx: { params: Promise<{ clientId: string }> },
) {
  const user = await getApiUser();
  if (!user) return unauthorized();

  const { clientId } = await ctx.params;
  const access = await assertCoachAccess(user.id, clientId);
  if (!access.ok) return notFound();
  // Coach-surface client export — block the admin bypass, matching the
  // compliance-export route's boundary ("coach screens never write/expose
  // client data to admin"). Admin has no legitimate use for a client snapshot
  // PDF here; deny rather than render under an admin session.
  if (access.isAdminBypass) return notFound();

  let parsed;
  try {
    parsed = SnapshotSchema.safeParse(await req.json());
  } catch {
    return badRequest("Invalid JSON body");
  }
  if (!parsed.success) return badRequest(parsed.error.issues[0]?.message ?? "Invalid input");

  const env = await getEnvAsync();

  // SOC2 CC6.3 — audit the client-financial-data export. The snapshot PDF
  // (balances, goals, 6-month spend) is the most sensitive single document a
  // coach can produce; the compliance-export PDF cites coach_access_log, so
  // without these two writes this disclosure was invisible to an auditor.
  void logCoachAccess({
    coachId:    user.id,
    customerId: clientId,
    action:     "export_snapshot_pdf",
    metadata:   { accounts: parsed.data.accounts.length, goals: parsed.data.goals.length },
  }).catch(() => undefined);
  void auditAction({
    userId:       user.id,
    action:       "coach.compliance_export",
    resourceType: "client",
    resourceId:   clientId,
    success:      true,
    metadata:     { type: "snapshot_pdf" },
  });

  // Pro-tier co-branding (white-label): the coach's practice name + tagline
  // on the band + footer. Same gating as the client-portal sidebar
  // (lib/coach/branding) — non-Pro coaches get plain Compound branding.
  // Best-effort: a branding read failure must never block the export.
  let coachBrand: { name: string; tagline: string | null } | null = null;
  try {
    const sub = await getCoachSubscriptionState(user.id);
    if (sub.hasActive && sub.plan === "pro") {
      const branding = await getBrandingForCoach(user.id);
      if (branding) {
        coachBrand = { name: branding.displayName, tagline: branding.brandTagline };
      }
    }
  } catch {
    // fall through to plain branding
  }

  const html = renderClientSnapshotHtml({ ...parsed.data, coachBrand });

  try {
    const pdf = await renderHtmlToPdf(env, html, { format: "Letter" });
    const safeName = parsed.data.clientName.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "client";
    const dateStamp = new Date().toISOString().slice(0, 10);
    return new NextResponse(pdf as unknown as BodyInit, {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `attachment; filename="snapshot-${safeName}-${dateStamp}.pdf"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (e) {
    log.error("render_failed", { err: e });
    return serverError("Could not generate PDF.");
  }
}
