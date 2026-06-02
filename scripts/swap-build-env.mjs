#!/usr/bin/env node
/**
 * Copies the right `.env.build.*` file to `.env.production.local` so the
 * next Next.js build picks up env-specific NEXT_PUBLIC_* values.
 *
 * Why this exists: `next build` always loads `.env.production`, regardless
 * of which Cloudflare env we ultimately deploy to. NEXT_PUBLIC_* values
 * get STATICALLY INLINED into both client and server bundles at build
 * time — wrangler.jsonc runtime vars cannot override them. So if dev and
 * prod need different NEXT_PUBLIC_SUPABASE_URL/_ANON_KEY (different
 * Supabase projects), we have to produce a build per target.
 *
 * Why .env.production.local instead of .env.production:
 *   Next.js env file precedence during a production build is:
 *     1. .env.production.local  (highest — gitignored, per-machine override)
 *     2. .env.local             (gitignored, used for local dev)
 *     3. .env.production        (committed, baseline for prod)
 *     4. .env                   (committed, default)
 *   A developer's `.env.local` typically points NEXT_PUBLIC_SUPABASE_URL at
 *   the DEV Supabase project so their `npm run dev` works. If we wrote the
 *   target env to `.env.production`, .env.local would SILENTLY OVERRIDE it
 *   for any local prod build — yielding a prod bundle baked with dev's
 *   Supabase URL. That's how production magic-link emails ended up coming
 *   from the dev Supabase project (2026-05-26 incident).
 *   `.env.production.local` sits above .env.local in the precedence order,
 *   so the swap can't be poisoned by personal dev config.
 *
 * Usage (called from package.json scripts, not by hand):
 *   node scripts/swap-build-env.mjs prod
 *   node scripts/swap-build-env.mjs dev
 */
import { copyFileSync, existsSync, rmSync } from "node:fs";

const target = process.argv[2];
if (!target || !["prod", "dev"].includes(target)) {
  console.error("Usage: swap-build-env.mjs <prod|dev>");
  process.exit(1);
}

const src  = `.env.build.${target}`;
const dest = ".env.production.local";

if (!existsSync(src)) {
  console.error(`[swap-build-env] source file ${src} not found`);
  process.exit(1);
}

// Clean any prior .env.production.local from a previous swap so we never
// stack stale lines (copyFileSync overwrites but doesn't trim, fine here
// since each .env.build.* is self-contained — keeping the rm for safety
// in case someone hand-edits and adds extra lines).
if (existsSync(dest)) rmSync(dest);

copyFileSync(src, dest);
console.log(`[swap-build-env] ${src} -> ${dest} (target: ${target})`);
