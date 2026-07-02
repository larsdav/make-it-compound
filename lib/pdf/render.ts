/**
 * Cloudflare Browser Rendering — HTML → PDF helper.
 *
 * Uses the REST API rather than the Workers binding so we don't have to
 * pull `@cloudflare/puppeteer` into the worker bundle. The route handler
 * posts HTML; CF returns a PDF binary.
 *
 * Required:
 *   - CLOUDFLARE_ACCOUNT_ID (var, already set)
 *   - CLOUDFLARE_API_TOKEN  (secret, already set — token must have the
 *     "Browser Rendering: Edit" permission)
 *
 * Endpoint reference:
 *   https://developers.cloudflare.com/browser-rendering/rest-api/pdf-endpoint/
 */

import type { CompoundEnv } from "@/lib/db/env";
import { withTimeout, RequestTimeoutError } from "@/lib/resilience";

const REST_ENDPOINT = (accountId: string) =>
  `https://api.cloudflare.com/client/v4/accounts/${accountId}/browser-rendering/pdf`;

// Ceiling on the Browser Rendering round-trip (Chromium spin-up + render can
// legitimately take several seconds; a hung request must not stall the caller
// — export routes and the monthly-report cron — indefinitely). A timeout is
// rethrown as PdfRenderError so callers keep handling one failure class.
const PDF_RENDER_TIMEOUT_MS = 30_000;

export interface PdfRenderOptions {
  /** Letter | A4 | etc. Defaults to "Letter". Sent lowercase to the CF API. */
  format?: "Letter" | "A4" | "Legal" | "letter" | "a4" | "legal";
  /** Print background colors and images. Defaults to true. */
  printBackground?: boolean;
  /** CSS margin per side (e.g. "0.5in"). Defaults to "0.4in" all sides. */
  margin?: { top?: string; right?: string; bottom?: string; left?: string };
  /** Force landscape. Defaults to false (portrait). */
  landscape?: boolean;
}

export class PdfRenderError extends Error {
  constructor(message: string, public readonly status?: number) {
    super(message);
    this.name = "PdfRenderError";
  }
}

export async function renderHtmlToPdf(
  env: CompoundEnv,
  html: string,
  options: PdfRenderOptions = {},
): Promise<Uint8Array> {
  const accountId = env.CLOUDFLARE_ACCOUNT_ID;
  const apiToken = env.CLOUDFLARE_API_TOKEN;
  if (!accountId || !apiToken) {
    throw new PdfRenderError("Browser Rendering not configured (missing account id or API token)");
  }

  const body = {
    html,
    pdfOptions: {
      format: (options.format ?? "letter").toLowerCase(),
      printBackground: options.printBackground ?? true,
      landscape: options.landscape ?? false,
      margin: {
        top:    options.margin?.top    ?? "0.4in",
        right:  options.margin?.right  ?? "0.4in",
        bottom: options.margin?.bottom ?? "0.4in",
        left:   options.margin?.left   ?? "0.4in",
      },
    },
  };

  let res: Response;
  try {
    res = await withTimeout(
      () =>
        fetch(REST_ENDPOINT(accountId), {
          method: "POST",
          headers: {
            Authorization: `Bearer ${apiToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify(body),
        }),
      PDF_RENDER_TIMEOUT_MS,
    );
  } catch (err) {
    if (err instanceof RequestTimeoutError) {
      throw new PdfRenderError(`Browser Rendering timed out after ${PDF_RENDER_TIMEOUT_MS}ms`);
    }
    throw err;
  }

  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    throw new PdfRenderError(
      `Browser Rendering failed: ${res.status} ${detail.slice(0, 500)}`,
      res.status,
    );
  }

  const buf = await res.arrayBuffer();
  return new Uint8Array(buf);
}
