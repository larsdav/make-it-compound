/**
 * /checkout — Paddle Billing checkout landing.
 *
 * Paddle's Default Payment Link points here. The server creates the Paddle
 * transaction (lib/billing/providers/paddle.ts createCheckout) and returns its
 * `checkout.url`, which is this page + `?_ptxn=<txn>&return=<successUrl>`.
 * This page loads Paddle.js and opens the checkout overlay for that
 * transaction; on completion it redirects to `return`.
 *
 * Public by design (no app session needed — the transaction already carries the
 * customer). Reads the client-side token + environment from runtime wrangler
 * vars, so it must be dynamically rendered.
 */

import type { Metadata } from "next";
import { CheckoutClient } from "./CheckoutClient";
import { safeReturnPath } from "./safe-return";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  robots: { index: false, follow: false },
};

export default async function CheckoutPage({
  searchParams,
}: {
  searchParams: Promise<{ _ptxn?: string; return?: string }>;
}) {
  const sp = await searchParams;
  const token = process.env.PADDLE_CLIENT_TOKEN ?? "";
  const environment: "sandbox" | "production" =
    (process.env.PADDLE_ENV ?? "sandbox") === "production" ? "production" : "sandbox";

  return (
    <CheckoutClient
      transactionId={sp._ptxn ?? null}
      returnUrl={safeReturnPath(sp.return)}
      token={token}
      environment={environment}
    />
  );
}
