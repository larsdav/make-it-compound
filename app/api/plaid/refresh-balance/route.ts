/**
 * POST /api/plaid/refresh-balance
 *
 * Body: { itemId: string }   — the plaid_items.item_id (NOT the row id)
 *
 * On-demand balance refresh. Hits Plaid /accounts/balance/get and updates
 * accounts.current_balance_cents + balance_updated_at for the user's rows.
 *
 * This is the ONLY place in the app that fetches balances from Plaid.
 * Every page render reads from the cached cents columns.
 *
 * Rate-limit: 5 requests per IP per minute to keep a user mashing the
 * Refresh button from racking up Plaid balance calls.
 */

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { validateBody } from "@/lib/validate";
import { rateLimit } from "@/lib/rate-limit";
import { refreshAccountBalances } from "@/lib/plaid/sync";
import { classifyPlaidError } from "@/lib/plaid";

const schema = z.object({
  itemId: z.string().min(1).max(200),
});

function getIp(req: NextRequest): string {
  return (
    req.headers.get("cf-connecting-ip") ??
    req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ??
    "unknown"
  );
}

export async function POST(req: NextRequest) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const limit = rateLimit(`plaid-refresh:ip:${getIp(req)}`, 5, 60_000);
  if (!limit.allowed) {
    return NextResponse.json(
      { error: "Too many refresh attempts. Try again in a minute." },
      { status: 429 },
    );
  }

  const parsed = await validateBody(req, schema);
  if (!parsed.ok) return parsed.response;
  const { itemId } = parsed.data;

  // Ownership check — confirm this Plaid item belongs to the calling user.
  // Service role lookup so RLS can't be bypassed via a forged item id.
  const admin = createAdminClient();
  const { data: item } = await admin
    .from("plaid_items")
    .select("user_id")
    .eq("item_id", itemId)
    .maybeSingle();

  if (!item || item.user_id !== user.id) {
    // 404 not 403 — same anti-enumeration posture as the rest of the app.
    return new NextResponse(null, { status: 404 });
  }

  try {
    const result = await refreshAccountBalances(itemId);
    return NextResponse.json({ ok: true, accountsUpdated: result.accountsUpdated });
  } catch (err) {
    const info = classifyPlaidError(err);
    return NextResponse.json(
      { error: info.userMessage, code: info.errorCode },
      { status: info.category === "needs_reauth" ? 409 : 500 },
    );
  }
}
