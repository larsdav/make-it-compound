/**
 * lib/pdf/render.ts — Browser Rendering REST helper.
 *
 *   • config guard: throws PdfRenderError when account id / token are unset
 *   • non-2xx surfaces as PdfRenderError with the upstream status
 *   • a hung request times out (~30s) and rethrows as PdfRenderError — the
 *     one failure class every caller already handles (audit 2026-07-01 WORK-3)
 */

import { renderHtmlToPdf, PdfRenderError } from "@/lib/pdf/render";
import type { CompoundEnv } from "@/lib/db/env";

const env = {
  CLOUDFLARE_ACCOUNT_ID: "test-account",
  CLOUDFLARE_API_TOKEN: "test-token",
} as unknown as CompoundEnv;

const originalFetch = global.fetch;

afterEach(() => {
  global.fetch = originalFetch;
  jest.useRealTimers();
});

it("throws PdfRenderError when Browser Rendering is not configured", async () => {
  await expect(
    renderHtmlToPdf({ CLOUDFLARE_ACCOUNT_ID: "x" } as unknown as CompoundEnv, "<p>hi</p>"),
  ).rejects.toBeInstanceOf(PdfRenderError);
});

it("returns the PDF bytes on success", async () => {
  const bytes = new Uint8Array([0x25, 0x50, 0x44, 0x46]); // %PDF
  global.fetch = jest.fn(async () => ({
    ok: true,
    status: 200,
    arrayBuffer: async () => bytes.buffer,
  }) as unknown as Response) as unknown as typeof fetch;

  const pdf = await renderHtmlToPdf(env, "<p>hi</p>");
  expect(Array.from(pdf)).toEqual([0x25, 0x50, 0x44, 0x46]);
});

it("throws PdfRenderError with the upstream status on non-2xx", async () => {
  global.fetch = jest.fn(async () => ({
    ok: false,
    status: 429,
    text: async () => "rate limited",
  }) as unknown as Response) as unknown as typeof fetch;

  const err = await renderHtmlToPdf(env, "<p>hi</p>").catch((e) => e);
  expect(err).toBeInstanceOf(PdfRenderError);
  expect((err as PdfRenderError).status).toBe(429);
});

it("times out a hung render and rethrows as PdfRenderError (not RequestTimeoutError)", async () => {
  jest.useFakeTimers();
  global.fetch = jest.fn(() => new Promise(() => { /* never settles */ })) as unknown as typeof fetch;

  const p = renderHtmlToPdf(env, "<p>hi</p>");
  // Attach the rejection expectation BEFORE advancing so the rejection is
  // observed (no unhandled-rejection noise), then fire the 30s timer.
  const assertion = expect(p).rejects.toMatchObject({
    name: "PdfRenderError",
    message: expect.stringContaining("timed out"),
  });
  jest.advanceTimersByTime(30_001);
  await assertion;
});
