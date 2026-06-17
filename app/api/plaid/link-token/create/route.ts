/**
 * POST /api/plaid/link-token/create
 *
 * Returns a short-lived Plaid Link token the browser passes to
 * `usePlaidLink()`. Two modes:
 *
 *   • New connection — body `{ mode: "create" }` (default). Includes the
 *     webhook URL so transactions/sync deltas land on our consumer.
 *   • Re-auth     — body `{ mode: "reauth", itemId: "<plaid_items.id>" }`.
 *     Decrypts the existing access_token and threads it through Link so
 *     the user sees the "Update mode" UX instead of starting fresh.
 *   • Manage accounts — body `{ mode: "manage", itemId: "<plaid_items.id>" }`.
 *     Same update-mode token as re-auth PLUS `update.account_selection_enabled`
 *     so Plaid shows the Account Select screen. This is the ONLY way to remove
 *     a single account from a connected Item — Plaid has no server-side
 *     "remove one account" call. After the user deselects accounts and Link
 *     closes, the client calls /api/plaid/items/[itemId]/reconcile-accounts to
 *     detect and detach what they removed.
 *
 * Auth: signed-in user. Rate-limited at 10/min/user — Link token creation
 * is cheap but spammy clients shouldn't churn tokens.
 */

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { apiError, unauthorized, badRequest, rateLimited, notFound } from "@/lib/api-error";
import { rateLimit } from "@/lib/rate-limit";
import {
  createPlaidClient, callPlaid, classifyPlaidError,
  PLAID_PRODUCTS, additionalConsentedProducts, PLAID_COUNTRY_CODES,
} from "@/lib/plaid";
import { decryptPlaidAccessToken } from "@/lib/encryption";
import { logger } from "@/lib/log";
import { CountryCode, Products } from "plaid";
import type { PlaidLinkTokenResponse } from "@/schemas/api/responses";

const BodySchema = z.union([
  z.object({ mode: z.literal("create").optional() }),
  z.object({ mode: z.literal("reauth"), itemId: z.string().uuid() }),
  z.object({ mode: z.literal("manage"), itemId: z.string().uuid() }),
]);

export async function POST(req: NextRequest) {
  const user = await getApiUser();
  if (!user) return unauthorized();

  const rl = rateLimit(`plaid-link-token:${user.id}`, 10, 60_000);
  if (!rl.allowed) return rateLimited(Math.ceil((rl.resetAt - Date.now()) / 1000));

  const body = BodySchema.safeParse(await req.json().catch(() => ({})));
  if (!body.success) return badRequest("Invalid request", body.error.issues);

  const env  = await getEnvAsync();
  const site = process.env.NEXT_PUBLIC_SITE_URL ?? "https://makeitcompound.com";

  const baseRequest = {
    user:          { client_user_id: user.id },
    client_name:   "Compound",
    language:      "en",
    country_codes: PLAID_COUNTRY_CODES as readonly string[] as CountryCode[],
    webhook:       `${site}/api/plaid/webhook`,
  };

  let request: Parameters<ReturnType<typeof createPlaidClient>["linkTokenCreate"]>[0];

  const mode = "mode" in body.data ? body.data.mode : "create";

  if (mode === "reauth" || mode === "manage") {
    // Update-mode flows — pass the existing access_token; `products` MUST be
    // omitted. `manage` additionally enables Account Select so the user can
    // add/remove individual accounts on the Item.
    const row = await env.DB_CORE
      .prepare(
        `SELECT access_token_encrypted FROM plaid_items
         WHERE id = ? AND user_id = ? LIMIT 1`,
      )
      .bind((body.data as { itemId: string }).itemId, user.id)
      .first<{ access_token_encrypted: string }>();
    if (!row) return notFound();

    let accessToken: string;
    try {
      accessToken = decryptPlaidAccessToken(row.access_token_encrypted);
    } catch {
      return apiError(500, "Could not decrypt stored token");
    }
    request = {
      ...baseRequest,
      access_token: accessToken,
      ...(mode === "manage" ? { update: { account_selection_enabled: true } } : {}),
    };
  } else {
    // products = REQUIRED at link time; additional_consented_products =
    // OPTIONAL "if this Item supports it" so brokers (Fidelity/Schwab/etc)
    // can connect via the Investments product without making transactions
    // a hard requirement. Plaid only bills the additional product when
    // the Item actually exposes accounts for it.
    // Only request products that are actually enabled on the Plaid account —
    // an unsupported product in additional_consented_products makes Plaid 400
    // the WHOLE request. Omit the field entirely when nothing is enabled.
    const additional = additionalConsentedProducts(env);
    request = {
      ...baseRequest,
      products: PLAID_PRODUCTS as readonly string[] as Products[],
      ...(additional.length > 0 ? { additional_consented_products: additional } : {}),
      transactions: { days_requested: 730 },
    };
  }

  try {
    const client = createPlaidClient();
    const { data } = await callPlaid(() => client.linkTokenCreate(request));
    // Wire shape is the shared contract (`PlaidLinkTokenResponse`): snake_case
    // `link_token`, matching Plaid's own field name. Both web + mobile read it.
    // `satisfies` pins the route to the single-source-of-truth shape so the
    // key can't silently drift again (the 2026-06-16 mobile crash).
    return NextResponse.json(
      { link_token: data.link_token, expiration: data.expiration } satisfies PlaidLinkTokenResponse,
    );
  } catch (err) {
    const info = classifyPlaidError(err);
    // Capture the underlying Plaid error so 502s here are diagnosable from
    // Workers tail / Sentry instead of guessing at the request shape.
    logger.error("plaid_link_token_create_failed", {
      mode,
      category: info.category,
      errorCode: info.errorCode,
      errorType: info.errorType,
    });
    return apiError(
      info.category === "rate_limited" ? 429 : 502,
      info.userMessage,
      { code: info.errorCode },
    );
  }
}
