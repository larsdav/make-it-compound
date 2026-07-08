import { headers } from "next/headers";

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
 * CSP: on the /app portal the tags carry the per-request nonce pulled from
 * the request CSP header (strict-dynamic requires it). On the marketing
 * homepage there is no request CSP header (the static marketing zone is
 * nonce-free — see isMarketingCspPath in middleware.ts), headers() may even
 * throw during build-time prerender, and the tags render WITHOUT a nonce —
 * allowed by the marketing CSP's 'unsafe-inline' + cdn.paddle.com /
 * public.profitwell.com host entries.
 *
 * The pw-auth token derives from PADDLE_CLIENT_TOKEN (`paddletoken_` prefix —
 * verified against the live profitwell.js request). PADDLE_CLIENT_TOKEN is a
 * public client-side value set in wrangler.jsonc (runtime) AND .env.build.*
 * (build), so the statically-prerendered homepage bakes the snippet in.
 * NO Subresource Integrity on paddle.js — Paddle mandates loading it directly
 * from cdn.paddle.com and rolls the file forward, so a pinned integrity=
 * would break on their next push.
 */
export default async function PaddleRetainScripts() {
  // headers() throws during build-time static generation — the homepage is
  // statically prerendered, so fall back to no nonce (see CSP note above).
  let h: Awaited<ReturnType<typeof headers>> | null = null;
  try { h = await headers(); } catch { h = null; }
  const cspNonce =
    h?.get("content-security-policy")?.match(/'nonce-([^']+)'/)?.[1] ?? "";

  const paddleClientToken = process.env.PADDLE_CLIENT_TOKEN ?? "";
  const profitwellToken = paddleClientToken ? `paddletoken_${paddleClientToken}` : "";

  return (
    <>
      <script
        src="https://cdn.paddle.com/paddle/v2/paddle.js"
        nonce={cspNonce || undefined}
        async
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
