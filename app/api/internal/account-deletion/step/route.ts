/**
 * POST /api/internal/account-deletion/step
 *
 * Per-step dispatcher for the AccountDeletionWorkflow (consumer worker). The
 * workflow runs on the consumer worker, but the deletion lib code depends on
 * OpenNext's getEnvAsync() which only resolves inside the main Next.js
 * worker context — so each workflow step calls back here via MAIN_APP
 * service binding.
 *
 * Auth: bearer JOBS_TRIGGER_SECRET (constant-time compare). Returns 404 (not
 * 401) on auth failure so the endpoint cannot be enumerated.
 *
 * Body: { step: "lookup" | "revoke-plaid" | "cancel-billing"
 *               | "delete-embeddings" | "sign-out"
 *               | "delete-d1" | "delete-auth" | "send-email",
 *         userId: string,
 *         email?: string | null }
 *
 * Each step delegates to the same idempotent helper in lib/lifecycle/deletion
 * that the legacy hardDeleteUser() wrapper uses, so the sequential and
 * workflow paths share one implementation.
 */

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { apiError, badRequest } from "@/lib/api-error";
import { verifyJobsTrigger } from "@/lib/queue/auth";
import {
  lookupAuthUserForDeletion,
  revokePlaidForUser,
  cancelBillingForUser,
  deleteUserVectorizeEmbeddings,
  signOutUserSessions,
  deleteUserR2Objects,
  deleteUserD1Rows,
  removeMarketingContactForUser,
  deleteAuthUserAndAudit,
  sendDeletionCompletedNotification,
} from "@/lib/lifecycle/deletion";
import { logger } from "@/lib/log";

const log = logger.child({ module: "api.internal.account-deletion.step" });

const BodySchema = z.object({
  step: z.enum([
    "lookup",
    "revoke-plaid",
    "cancel-billing",
    "delete-embeddings",
    "sign-out",
    "delete-r2",
    "delete-d1",
    "remove-marketing",
    "delete-auth",
    "send-email",
  ]),
  userId: z.string().uuid(),
  email:  z.string().email().nullable().optional(),
});

export async function POST(req: NextRequest) {
  const auth = verifyJobsTrigger(req.headers.get("authorization"));
  if (!auth.authorized) {
    return new NextResponse(null, { status: 404 });
  }

  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return badRequest("Invalid JSON");
  }
  const parsed = BodySchema.safeParse(raw);
  if (!parsed.success) return badRequest("Invalid body", parsed.error.flatten());

  const { step, userId, email } = parsed.data;

  try {
    switch (step) {
      case "lookup": {
        const r = await lookupAuthUserForDeletion(userId);
        return NextResponse.json(r);
      }
      case "revoke-plaid": {
        const r = await revokePlaidForUser(userId);
        return NextResponse.json(r);
      }
      case "cancel-billing": {
        const r = await cancelBillingForUser(userId);
        return NextResponse.json(r);
      }
      case "delete-embeddings": {
        const r = await deleteUserVectorizeEmbeddings(userId);
        return NextResponse.json(r);
      }
      case "sign-out": {
        await signOutUserSessions(userId);
        return NextResponse.json({ ok: true });
      }
      case "delete-r2": {
        const r = await deleteUserR2Objects(userId);
        return NextResponse.json(r);
      }
      case "delete-d1": {
        await deleteUserD1Rows(userId);
        return NextResponse.json({ ok: true });
      }
      case "remove-marketing": {
        const r = await removeMarketingContactForUser(email ?? null);
        return NextResponse.json(r);
      }
      case "delete-auth": {
        const r = await deleteAuthUserAndAudit(userId, email ?? null);
        return NextResponse.json(r);
      }
      case "send-email": {
        await sendDeletionCompletedNotification(email ?? null);
        return NextResponse.json({ ok: true });
      }
    }
  } catch (err) {
    // Log the detail server-side; never return the raw error message in the
    // response body (it can carry internal identifiers / SQL fragments).
    log.error("step_failed", { step, userId, err });
    return apiError(500, "Deletion step failed", { code: "step_failed", extra: { step } });
  }
}
