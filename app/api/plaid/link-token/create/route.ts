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
  PLAID_PRODUCTS, PLAID_ADDITIONAL_CONSENTED_PRODUCTS, PLAID_COUNTRY_CODES,
} from "@/lib/plaid";
import { decryptPlaidAccessToken } from "@/lib/encryption";
import { CountryCode, Products } from "plaid";

const BodySchema = z.union([
  z.object({ mode: z.literal("create").optional() }),
  z.object({ mode: z.literal("reauth"), itemId: z.string().uuid() }),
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

  if ("mode" in body.data && body.data.mode === "reauth") {
    // Re-auth flow — pass the existing access_token; `products` MUST be omitted.
    const row = await env.DB_CORE
      .prepare(
        `SELECT access_token_encrypted FROM plaid_items
         WHERE id = ? AND user_id = ? LIMIT 1`,
      )
      .bind(body.data.itemId, user.id)
      .first<{ access_token_encrypted: string }>();
    if (!row) return notFound();

    let accessToken: string;
    try {
      accessToken = decryptPlaidAccessToken(row.access_token_encrypted);
    } catch {
      return apiError(500, "Could not decrypt stored token");
    }
    request = { ...baseRequest, access_token: accessToken };
  } else {
    // products = REQUIRED at link time; additional_consented_products =
    // OPTIONAL "if this Item supports it" so brokers (Fidelity/Schwab/etc)
    // can connect via the Investments product without making transactions
    // a hard requirement. Plaid only bills the additional product when
    // the Item actually exposes accounts for it.
    request = {
      ...baseRequest,
      products: PLAID_PRODUCTS as readonly string[] as Products[],
      additional_consented_products:
        PLAID_ADDITIONAL_CONSENTED_PRODUCTS as readonly string[] as Products[],
      transactions: { days_requested: 730 },
    };
  }

  try {
    const client = createPlaidClient();
    const { data } = await callPlaid(() => client.linkTokenCreate(request));
    return NextResponse.json({ linkToken: data.link_token, expiration: data.expiration });
  } catch (err) {
    const info = classifyPlaidError(err);
    return apiError(
      info.category === "rate_limited" ? 429 : 502,
      info.userMessage,
      { code: info.errorCode },
    );
  }
}
