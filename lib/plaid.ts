import { Configuration, PlaidApi, PlaidEnvironments } from "plaid";

/**
 * Plaid API client. Reads creds from env at call time so missing values
 * fail loudly only when an endpoint actually hits Plaid (lets the rest of
 * the site build/run without Plaid configured).
 */
export function createPlaidClient() {
  const clientId = process.env.PLAID_CLIENT_ID;
  const secret = process.env.PLAID_SECRET;
  const env = process.env.PLAID_ENV ?? "sandbox";

  if (!clientId || !secret) {
    throw new Error("Missing PLAID_CLIENT_ID or PLAID_SECRET in env.");
  }

  const basePath =
    env === "production"
      ? PlaidEnvironments.production
      : env === "development"
        ? PlaidEnvironments.development
        : PlaidEnvironments.sandbox;

  return new PlaidApi(
    new Configuration({
      basePath,
      baseOptions: {
        headers: {
          "PLAID-CLIENT-ID": clientId,
          "PLAID-SECRET": secret,
        },
      },
    })
  );
}

export const PLAID_PRODUCTS = ["transactions", "auth"] as const;
export const PLAID_COUNTRY_CODES = ["US"] as const;
