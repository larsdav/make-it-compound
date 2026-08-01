/**
 * Pins the Paddle Retain snippet-checker contract on PaddleRetainScripts.
 *
 * Paddle's installation/snippet checker fetches the live homepage and greps
 * the RAW HTML for the paddle.js tag and the legacy ProfitWell loader snippet
 * (`id="profitwell-js"` + public.profitwell.com/js/profitwell.js). These
 * assertions guard the exact rendered shape so a refactor (e.g. a move to
 * next/script, a snippet rewrite, or an attribute change) can't silently
 * break the checker's PASS state. Added 2026-08-01 alongside the async→defer
 * swap on paddle.js.
 *
 * ALSO guards the static-prerender contract: the component must NOT import
 * next/headers. Its old headers()-in-try/catch pattern silently flipped the
 * homepage to per-request SSR on Next 16 (dynamic access is recorded before
 * the throw, so catching no longer keeps the route static) — the nonce is a
 * prop now, passed by the (already-dynamic) /app portal layout.
 */
import type { ReactElement } from "react";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import PaddleRetainScripts, {
  extractCspNonce,
} from "@/components/billing/PaddleRetainScripts";

type ScriptEl = ReactElement<Record<string, unknown>>;

function renderScripts(props?: { cspNonce?: string | null }): ScriptEl[] {
  const el = PaddleRetainScripts(props ?? {}) as ReactElement<{ children: unknown }>;
  const raw = el.props.children;
  const kids = (Array.isArray(raw) ? raw : [raw]).filter(Boolean);
  return kids as ScriptEl[];
}

describe("PaddleRetainScripts — Retain snippet-checker contract", () => {
  const ORIGINAL_TOKEN = process.env.PADDLE_CLIENT_TOKEN;

  afterEach(() => {
    if (ORIGINAL_TOKEN === undefined) delete process.env.PADDLE_CLIENT_TOKEN;
    else process.env.PADDLE_CLIENT_TOKEN = ORIGINAL_TOKEN;
  });

  it("never imports next/headers (headers() would flip the homepage to per-request SSR)", () => {
    const source = readFileSync(
      join(process.cwd(), "components/billing/PaddleRetainScripts.tsx"),
      "utf8",
    );
    expect(source).not.toContain("next/headers");
  });

  it("renders the literal paddle.js tag with defer (not async, not next/script)", () => {
    process.env.PADDLE_CLIENT_TOKEN = "test_tok_123";
    const kids = renderScripts();
    const paddle = kids.find(
      (k) => k.props.src === "https://cdn.paddle.com/paddle/v2/paddle.js",
    );
    expect(paddle).toBeDefined();
    expect(paddle?.type).toBe("script");
    // defer never interrupts HTML parsing; async (the pre-2026-08-01 value)
    // can. PaddleScript's initializePaddle discovers this tag by querySelector
    // on the src URL, so the attribute is free to stay defer.
    expect(paddle?.props.defer).toBe(true);
    expect(paddle?.props.async).toBeUndefined();
    // No SRI — Paddle rolls the CDN file forward; integrity= would break it.
    expect(paddle?.props.integrity).toBeUndefined();
    // Homepage path (no prop) renders nonce-free — the marketing CSP has no
    // nonce and the page must stay statically renderable.
    expect(paddle?.props.nonce).toBeUndefined();
  });

  it("renders the ProfitWell loader snippet exactly as the checker greps it", () => {
    process.env.PADDLE_CLIENT_TOKEN = "test_tok_123";
    const kids = renderScripts();
    const pw = kids.find((k) => k.props.id === "profitwell-js");
    expect(pw).toBeDefined();
    expect(pw?.type).toBe("script");
    // pw-auth token derives from PADDLE_CLIENT_TOKEN with the paddletoken_
    // prefix (verified against the live profitwell.js request — CLAUDE.md).
    expect(pw?.props["data-pw-auth"]).toBe("paddletoken_test_tok_123");
    const html = (pw?.props.dangerouslySetInnerHTML as { __html: string }).__html;
    // Loader-only snippet per Paddle's SPA guide: defines the queue stub and
    // injects profitwell.js — no profitwell('start'…) call.
    expect(html).toContain("https://public.profitwell.com/js/profitwell.js");
    expect(html).toContain("'profitwell'");
    expect(html).not.toContain("profitwell('start'");
  });

  it("stamps the passed CSP nonce onto both tags (the /app portal path)", () => {
    process.env.PADDLE_CLIENT_TOKEN = "test_tok_123";
    const kids = renderScripts({ cspNonce: "abc123" });
    const paddle = kids.find(
      (k) => k.props.src === "https://cdn.paddle.com/paddle/v2/paddle.js",
    );
    const pw = kids.find((k) => k.props.id === "profitwell-js");
    expect(paddle?.props.nonce).toBe("abc123");
    expect(pw?.props.nonce).toBe("abc123");
  });

  it("extractCspNonce pulls the nonce the portal middleware stamps on the CSP", () => {
    expect(
      extractCspNonce("script-src 'self' 'nonce-abc123' 'strict-dynamic'"),
    ).toBe("abc123");
    expect(extractCspNonce(null)).toBe("");
    expect(extractCspNonce("script-src 'self'")).toBe("");
  });

  it("omits the ProfitWell snippet (but keeps paddle.js) when the token is unset", () => {
    delete process.env.PADDLE_CLIENT_TOKEN;
    const kids = renderScripts();
    expect(kids.some((k) => k.props.id === "profitwell-js")).toBe(false);
    expect(
      kids.some((k) => k.props.src === "https://cdn.paddle.com/paddle/v2/paddle.js"),
    ).toBe(true);
  });
});
