/**
 * Lazy client-side Sentry loader — the ONLY module that imports the browser
 * SDK in the client bundle, and the ONLY place `Sentry.init` runs in the
 * browser.
 *
 * Why lazy (2026-07-15 page-weight audit): `@sentry/nextjs`'s browser bundle
 * is ~170 KB gzipped (~550 KB raw) — the single largest chunk on every
 * marketing page, shipped to every anonymous visitor for error capture alone.
 * Routing every SDK touch through this dynamic `import()` moves it out of the
 * eager chunk graph:
 *
 *   • Product surfaces (/app, /coach, /admin, /auth) still load + init at
 *     boot (instrumentation-client.ts) — same coverage as before, fetched as
 *     an async chunk instead of an eager one.
 *   • Marketing pages fetch NOTHING until the first non-ignored error fires
 *     (deferred listeners in instrumentation-client.ts) or the visitor
 *     SPA-navigates into a product surface.
 *   • Handled errors (lib/log-client.ts) route through here too, so
 *     captureException can never run against an un-init'd SDK — that was a
 *     silent-drop hazard once init stopped being eager.
 *
 * init with an empty DSN stays a no-op (`enabled: false` in
 * sharedSentryOptions), same as the old eager init — callers don't gate on
 * the DSN here; instrumentation-client gates its *proactive* loads on it so
 * dev/CI never fetch the chunk for sends that would go nowhere.
 */

import { sharedSentryOptions } from "@/lib/sentry-config";

export type SentryClient = typeof import("@sentry/nextjs");

/**
 * Product surfaces get Session Replay; marketing does not. Replay's quota
 * (1% baseline + 100%-on-error) is burned per PAGE LOAD, and the anonymous
 * marketing site is the highest-traffic AND highest-bot-traffic surface —
 * see the 2026-07-10 note in lib/sentry-config.ts.
 */
const PRODUCT_SURFACE_RE = /^\/(app|coach|admin|auth)(\/|$)/;

export function isProductSurfacePath(pathname: string): boolean {
  return PRODUCT_SURFACE_RE.test(pathname);
}

let sdk: SentryClient | null = null;
let sdkPromise: Promise<SentryClient | null> | null = null;

/** The SDK module if it has already been loaded + init'd this page load. */
export function getLoadedSentry(): SentryClient | null {
  return sdk;
}

/**
 * Load and init the browser SDK exactly once per hard page load; subsequent
 * calls return the same promise. `replay` defaults from the CURRENT pathname
 * — pass it explicitly when the decision belongs to a different path (e.g. a
 * router transition into the portal). The first caller wins; the flag is
 * ignored once init has started.
 *
 * Never rejects — a failed import/init resolves to null (ad-blockers block
 * Sentry hosts routinely; error reporting must never break the app).
 */
export function ensureSentryClient(opts?: { replay?: boolean }): Promise<SentryClient | null> {
  if (typeof window === "undefined") return Promise.resolve(null);
  if (!sdkPromise) {
    const withReplay = opts?.replay ?? isProductSurfacePath(window.location.pathname);
    sdkPromise = import("@sentry/nextjs")
      .then((Sentry) => {
        Sentry.init({
          ...sharedSentryOptions,
          integrations: withReplay
            ? [
                Sentry.replayIntegration({
                  // Never capture form inputs — financial app, any field
                  // could be an account number, SSN, or password.
                  maskAllInputs: true,
                  blockAllMedia: false,
                }),
              ]
            : [],
        });
        sdk = Sentry;
        return Sentry;
      })
      .catch(() => null);
  }
  return sdkPromise;
}
