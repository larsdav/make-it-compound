"use client";

import { useState } from "react";
import Script from "next/script";
import { safeReturnPath } from "./safe-return";

type PaddleEvent = { name?: string; data?: { custom_data?: { return_url?: string } } };

// Local structural view of the global `window.Paddle` this page uses. We read it
// via a cast rather than augmenting `Window` globally: the `@paddle/paddle-js`
// package (used by components/billing/PaddleScript) already declares
// `Window.Paddle`, and a second global augmentation with a different shape would
// collide ("subsequent property declarations must have the same type").
type PaddleCheckoutGlobal = {
  Environment?: { set: (env: string) => void };
  Initialize: (opts: { token: string; eventCallback?: (e: PaddleEvent) => void }) => void;
  Checkout: { open: (opts: Record<string, unknown>) => void };
};

// Open-redirect guard: `url` is attacker-influenceable (it comes from the
// `?return=` query param via the `returnUrl` prop, OR from the Paddle event's
// custom_data.return_url). safeReturnPath rejects absolute / protocol-relative
// values and falls back to /app, so this only ever yields a same-origin URL.
function toAbsolute(url: string): string {
  const path = safeReturnPath(url);
  if (typeof window === "undefined") return path;
  return window.location.origin + path;
}

export function CheckoutClient({
  transactionId,
  returnUrl,
  token,
  environment,
}: {
  transactionId: string | null;
  returnUrl: string;
  token: string;
  environment: "sandbox" | "production";
}) {
  const [error, setError] = useState<string | null>(null);

  function openCheckout() {
    const Paddle = (window as unknown as { Paddle?: PaddleCheckoutGlobal }).Paddle;
    if (!Paddle) return setError("Checkout failed to load. Please try again.");
    if (!token) return setError("Checkout isn’t configured. Please contact support.");
    if (!transactionId) return setError("Missing checkout reference. Please restart from billing.");
    try {
      // Sandbox must be set BEFORE Initialize; production is the default.
      if (environment === "sandbox") Paddle.Environment?.set?.("sandbox");
      Paddle.Initialize({
        token,
        eventCallback: (e) => {
          if (e?.name === "checkout.completed") {
            // The post-payment redirect rides in the transaction's custom_data
            // (set server-side in createCheckout); fall back to the prop.
            const ret = e?.data?.custom_data?.return_url ?? returnUrl;
            window.location.href = toAbsolute(ret);
          }
        },
      });
      Paddle.Checkout.open({
        transactionId,
        settings: { displayMode: "overlay" },
      });
    } catch {
      setError("Could not open checkout. Please try again.");
    }
  }

  return (
    <main className="min-h-screen grid place-items-center bg-paper px-6 text-center">
      <Script
        src="https://cdn.paddle.com/paddle/v2/paddle.js"
        strategy="afterInteractive"
        onLoad={openCheckout}
        onError={() => setError("Could not load checkout. Please try again.")}
      />
      {error ? (
        <div className="max-w-sm">
          <p className="text-ink font-semibold mb-2">We couldn’t open checkout</p>
          <p className="text-sage text-sm mb-5">{error}</p>
          <a
            href="/app/settings/billing"
            className="inline-block px-4 py-2 bg-brand-green text-white rounded-xl text-sm font-semibold hover:bg-brand-green/90"
          >
            Back to billing
          </a>
        </div>
      ) : (
        <div className="text-sage text-sm" role="status" aria-live="polite">
          Opening secure checkout…
        </div>
      )}
    </main>
  );
}
