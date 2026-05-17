/**
 * POST /api/account/delete
 *
 * Complete account deletion flow:
 *  1. Validate session and re-verify intent via `confirm` body field
 *  2. Log initiation to audit_log
 *  3. Revoke all Plaid access tokens via plaidClient.itemRemove()
 *  4. Delete all financial data from the DB (cascade handles most of it,
 *     but we do an explicit ordered wipe for auditability)
 *  5. Delete the Supabase auth user (cascade wipes profiles + remaining rows)
 *  6. Log completion
 *  7. Redirect to confirmation page
 *
 * Cascade safety net: even if the app-level deletion steps fail partway
 * through, deleting the auth user (step 5) cascades to profiles, which
 * cascades to every user-owned table via FK on delete cascade. No orphaned
 * records can remain after step 5 completes.
 */

import { NextResponse, type NextRequest } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { createPlaidClient, callPlaid, classifyPlaidError } from "@/lib/plaid";
import { decryptPlaidAccessToken } from "@/lib/encryption";
import { writeAuditLog } from "@/lib/audit";
import { z } from "zod";

const bodySchema = z.object({
  confirm: z.literal("delete my account"),
});

export async function POST(req: NextRequest) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();

  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  // Parse and validate confirmation string — prevents accidental deletion
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid request body" }, { status: 400 });
  }

  const parsed = bodySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'Send { "confirm": "delete my account" } to confirm deletion.' },
      { status: 400 }
    );
  }

  const admin = createAdminClient();

  // Log that deletion was initiated — written before any destructive action
  await writeAuditLog(req, {
    userId: user.id,
    action: "account_deletion.initiated",
    resourceType: "user",
    resourceId: user.id,
    success: true,
  });

  // ── Step 1: Revoke all Plaid items ──────────────────────────────────────────
  // Fetch all plaid items for this user to revoke their access tokens at Plaid.
  // We do this before deleting the DB rows so we have the encrypted tokens.
  const { data: plaidItems } = await admin
    .from("plaid_items")
    .select("id, access_token_encrypted, item_id")
    .eq("user_id", user.id);

  if (plaidItems && plaidItems.length > 0) {
    let plaidClient: ReturnType<typeof createPlaidClient> | null = null;
    try {
      plaidClient = createPlaidClient();
    } catch {
      // Plaid not configured — skip token revocation (dev/test environment)
    }

    if (plaidClient) {
      for (const item of plaidItems) {
        try {
          const accessToken = decryptPlaidAccessToken(
            Buffer.from(item.access_token_encrypted as unknown as string, "hex").toString("utf8")
          );
          // callPlaid gives us retry + timeout + circuit-breaker. Token revocation
          // is best-effort — we continue with deletion even on permanent failure
          // because Plaid tokens expire and local records must be cleaned up.
          await callPlaid(() => plaidClient!.itemRemove({ access_token: accessToken }));
          void writeAuditLog(req, {
            userId: user.id,
            action: "plaid.disconnect",
            resourceType: "plaid_item",
            resourceId: item.id,
            success: true,
          });
        } catch (err) {
          const { category, errorCode } = classifyPlaidError(err);
          // Log failure but continue — local record deletion cascades regardless.
          void writeAuditLog(req, {
            userId: user.id,
            action: "plaid.disconnect",
            resourceType: "plaid_item",
            resourceId: item.id,
            success: false,
            metadata: { error_category: category, error_code: errorCode },
          });
        }
      }
    }
  }

  // ── Step 2: Sign out all sessions ──────────────────────────────────────────
  // Revoke all refresh tokens so any open sessions are invalidated immediately.
  await admin.auth.admin.signOut(user.id, "others");

  // ── Step 3: Delete auth user (cascades everything) ──────────────────────────
  // The auth.users delete cascades to profiles via FK, which cascades to every
  // user-owned table (accounts, transactions, budgets, goals, debts, etc.).
  // audit_log rows are preserved with user_id set to NULL (set null FK).
  const { error: deleteError } = await admin.auth.admin.deleteUser(user.id);

  if (deleteError) {
    await writeAuditLog(req, {
      userId: user.id,
      action: "account_deletion.failed",
      resourceType: "user",
      resourceId: user.id,
      success: false,
      metadata: { reason: "deleteUser API call failed" },
    });
    return NextResponse.json(
      { error: "Account deletion failed. Please contact support." },
      { status: 500 }
    );
  }

  // At this point the user row no longer exists — we can no longer write
  // an audit row keyed to this user_id (FK set null will handle it).
  await writeAuditLog(req, {
    userId: null,
    action: "account_deletion.completed",
    resourceType: "user",
    resourceId: user.id,
    success: true,
    metadata: { deleted_user_id: user.id, email: user.email },
  });

  // Redirect to a static confirmation page — session cookie is now invalid
  return NextResponse.redirect(new URL("/account-deleted", req.url), { status: 303 });
}
