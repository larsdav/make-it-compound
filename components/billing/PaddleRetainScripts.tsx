/**
 * Paddle.js + ProfitWell/Retain engagement snippet — LITERAL script tags in
 * the server-rendered HTML.
 *
 * Lived in the ROOT layout until 2026-07-07, which shipped both third-party
 * scripts on every route (every legal page, blog post, help article, and
 * calculator) even though only two surfaces ever initialize them: the
 * marketing HOMEPAGE (Retain snippet checker + Retain on the public site) and
 * the authenticated /app portal (Retain interventions via PaddleScript's
 * initializePaddle + pwCustomer). Mount this component ONLY on those two
 * surfaces — everywhere else the scripts are dead weight on CWV.
 *
 * Why literal tags (not next/script): Paddle's installation/snippet checker
 * fetches the page and greps the RAW HTML for the paddle.js tag and the
 * legacy ProfitWell snippet (`id="profitwell-js"` +
 * public.profitwell.com/js/profitwell.js). next/script
 * `strategy="beforeInteractive"` renders a <link rel=preload> + __next_s
 * bootstrap entry with no literal <script src>, so the checker finds nothing.
 *
 * CSP: on the /app portal the tags carry the per-request nonce
 * (strict-dynamic requires it) — passed in as the `cspNonce` PROP by the
 * portal layout, which is dynamic anyway and already reads headers(). On the
 * marketing homepage no nonce is passed and the tags render WITHOUT one —
 * allowed by the marketing CSP's 'unsafe-inline' + cdn.paddle.com /
 * public.profitwell.com host entries (the static marketing zone is
 * nonce-free — see isMarketingCspPath in middleware.ts).
 *
 * DO NOT call headers() in this component (it did until 2026-08-01, wrapped
 * in try/catch on the theory that catching the DynamicServerError keeps the
 * page static). On Next 16 the dynamic access is RECORDED before the throw,
 * so the catch no longer saves the route: the homepage silently flipped to
 * per-request SSR — "/" vanished from prerender-manifest.json, every visit
 * paid a 1–2s render, and OpenNext cache interception had nothing to serve.
 * Taking the nonce as a prop keeps this component statically renderable by
 * construction.
 *
 * The pw-auth token derives from PADDLE_CLIENT_TOKEN (`paddletoken_` prefix —
 * verified against the live profitwell.js request). PADDLE_CLIENT_TOKEN is a
 * public client-side value set in wrangler.jsonc (runtime) AND .env.build.*
 * (build), so the statically-prerendered homepage bakes the snippet in.
 * NO Subresource Integrity on paddle.js — Paddle mandates loading it directly
 * from cdn.paddle.com and rolls the file forward, so a pinned integrity=
 * would break on their next push.
 */

/** Pull the per-request script nonce out of a CSP header value (the portal
 *  middleware stamps the same nonce on the request CSP — see middleware.ts). */
export function extractCspNonce(cspHeader: string | null | undefined): string {
  return cspHeader?.match(/'nonce-([^']+)'/)?.[1] ?? "";
}

export default function PaddleRetainScripts({
  cspNonce = "",
}: {
  /** Per-request CSP nonce on the nonce'd portal CSP; omit on the nonce-free
   *  static marketing homepage. */
  cspNonce?: string | null;
} = {}) {
  const paddleClientToken = process.env.PADDLE_CLIENT_TOKEN ?? "";
  const profitwellToken = paddleClientToken ? `paddletoken_${paddleClientToken}` : "";

  return (
    <>
      {/* `defer` (was `async` until 2026-08-01): async scripts still pause the
          parser to execute the moment the download finishes; defer never
          interrupts parsing and runs before DOMContentLoaded. Retain is
          best-effort, so the later execution point is safe, and
          PaddleScript's initializePaddle discovers this tag via querySelector
          on the src URL (attribute-independent, verified in @paddle/paddle-js).
          If Paddle's Retain snippet checker ever flags the install after this
          change, revert to `async` — the checker contract we rely on is the
          ProfitWell snippet below, not this tag's attributes. */}
      <script
        src="https://cdn.paddle.com/paddle/v2/paddle.js"
        nonce={cspNonce || undefined}
        defer
      />
      {/* Loader-only snippet per Paddle's SPA install guide — NO
          `profitwell('start'…)` call; user identity is attached after login
          by PaddleScript's initializePaddle + pwCustomer on /app. */}
      {profitwellToken && (
        <script
          id="profitwell-js"
          data-pw-auth={profitwellToken}
          nonce={cspNonce || undefined}
          dangerouslySetInnerHTML={{
            __html:
              "(function(i,s,o,g,r,a,m){i[o]=i[o]||function(){(i[o].q=i[o].q||[]).push(arguments)};" +
              "a=s.createElement(g);m=s.getElementsByTagName(g)[0];a.async=1;a.src=r+'?auth='+" +
              "s.getElementById(o+'-js').getAttribute('data-pw-auth');m.parentNode.insertBefore(a,m);" +
              "})(window,document,'profitwell','script','https://public.profitwell.com/js/profitwell.js');",
          }}
        />
      )}
    </>
  );
}
