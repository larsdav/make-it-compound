"use client";

import dynamic from "next/dynamic";

/**
 * Lazy-loading wrapper around PaddleScriptClient — mirrors the
 * DashboardChartsLazy.tsx / SpendingChartsLazy.tsx pattern (next/dynamic +
 * ssr:false) so the `@paddle/paddle-js` SDK ships as its own chunk, fetched
 * only once this component actually mounts client-side, instead of being
 * statically bundled into every page that imports { PaddleScript } —
 * previously every authenticated /app/* page (via app/(app)/layout.tsx) plus
 * the marketing homepage.
 *
 * `ssr: false` because Paddle.js is a browser-only SDK (it injects its own
 * <script> tag and touches `window`); there's nothing useful to render on the
 * server. This is safe to call here specifically because THIS file is itself
 * "use client" — `ssr: false` is only disallowed when `dynamic()` is called
 * directly inside a Server Component. Server Components (both mount sites
 * are async Server Components) can still freely render the resulting
 * `PaddleScript` the same as before; only the SDK import moves off their
 * critical bundle.
 *
 * No `loading` fallback needed: PaddleScriptClient always renders `null`
 * itself (it's a side-effect-only script loader, never visible UI), so the
 * pre-chunk-load gap is already a zero-layout-impact null — matching the
 * skeleton rule's exception for elements that render nothing by default.
 *
 * Callers (app/(app)/layout.tsx, app/(main)/page.tsx) import this exact
 * `{ PaddleScript }` name from this exact module path, unchanged — only the
 * internals moved to PaddleScriptClient.tsx.
 */
export const PaddleScript = dynamic(
  () => import("./PaddleScriptClient").then((m) => m.PaddleScriptClient),
  { ssr: false, loading: () => null },
);
