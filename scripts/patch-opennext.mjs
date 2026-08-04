#!/usr/bin/env node
/**
 * Postinstall patch — OpenNext cache interception for the ROOT path ("/").
 *
 * WHY THIS EXISTS (2026-08-01)
 * `enableCacheInterception` (open-next.config.ts) lets cached ISR/SSG pages be
 * served straight from R2 without invoking the Next server. It works for every
 * route EXCEPT the bare "/" — an upstream bug in @opennextjs/aws:
 *
 *     localizedPath = localizedPath.replace(/\/$/, "");        // "/"  ->  ""
 *     ...includes(localizedPath ?? "/")                        // "" ?? "/"  ->  ""   (never "/")
 *     ...incrementalCache.get(localizedPath ?? "/index")       // "" ?? "/index" -> ""
 *
 * `??` only substitutes for null/undefined, never for the empty string the
 * trailing-slash strip produces, so the root path never matches the prerender
 * manifest and is never looked up in the cache. The author's `?? "/index"`
 * fallback shows `||` was the intent. Verified against the live R2 cache: the
 * homepage entry IS stored under the cache key "/index"
 * (sha256("/index") = 3f750c64…, present in make-it-compound-opennext-cache).
 *
 * Effect without the patch: the homepage — the most-visited page on the site —
 * pays a full Next render on every ISR miss (~320-470ms warm, up to ~2.2s on a
 * cold isolate) while /pricing, /blog etc. serve intercepted in ~250-300ms.
 *
 * Still unfixed upstream in @opennextjs/aws 4.1.0 (checked 2026-08-01).
 * REMOVE THIS SCRIPT once upstream ships the fix (the guard test below will
 * tell you: it passes either way, but this script will warn that it found
 * nothing to patch).
 *
 * WHY NOT patch-package: this repo's dependency tree cannot resolve a new
 * install (`@sanity/table` peer-conflicts with `sanity@6`), so `npm install -D
 * patch-package` fails outright and would require --legacy-peer-deps + a
 * lockfile churn. This script has zero dependencies and touches nothing else.
 *
 * Contract: idempotent (safe to re-run), never fails the install (an upstream
 * refactor prints a warning and exits 0). __tests__/build/opennext-root-
 * interception.test.ts asserts the shipped adapter can actually intercept "/",
 * so a silently-unapplied patch fails CI instead of silently costing latency.
 */
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const TARGET = join(
  ROOT,
  "node_modules/@opennextjs/aws/dist/core/routing/cacheInterceptor.js",
);

/** [find, replace] — both must be present (or already applied) to succeed. */
const EDITS = [
  [
    'includes(localizedPath ?? "/")',
    'includes(localizedPath || "/")',
  ],
  [
    'incrementalCache.get(localizedPath ?? "/index")',
    'incrementalCache.get(localizedPath || "/index")',
  ],
];

if (!existsSync(TARGET)) {
  // Dependency not installed yet (or pruned) — nothing to do, never fatal.
  console.warn("[patch-opennext] skipped: cacheInterceptor.js not found");
  process.exit(0);
}

const original = readFileSync(TARGET, "utf8");
let patched = original;
let applied = 0;
let alreadyOk = 0;

for (const [find, replace] of EDITS) {
  if (patched.includes(replace)) {
    alreadyOk += 1;
    continue;
  }
  if (!patched.includes(find)) continue;
  patched = patched.replace(find, replace);
  applied += 1;
}

if (applied > 0) {
  writeFileSync(TARGET, patched);
  console.log(
    `[patch-opennext] applied ${applied} root-path interception fix(es) to @opennextjs/aws`,
  );
} else if (alreadyOk === EDITS.length) {
  // Idempotent no-op: already patched this install, or upstream fixed it.
} else {
  console.warn(
    "[patch-opennext] WARNING: expected code not found in cacheInterceptor.js — " +
      "upstream may have refactored. The homepage will fall back to full " +
      "server rendering (slower, still correct). See scripts/patch-opennext.mjs.",
  );
}
