#!/usr/bin/env node
/**
 * Copies the right `.env.build.*` file to `.env.production` so the next
 * Next.js build picks up env-specific NEXT_PUBLIC_* values.
 *
 * Why this exists: `next build` always loads `.env.production`, regardless
 * of which Cloudflare env we ultimately deploy to. NEXT_PUBLIC_* values
 * get STATICALLY INLINED into both client and server bundles at build
 * time — wrangler.jsonc runtime vars cannot override them. So if dev and
 * prod need different NEXT_PUBLIC_SUPABASE_URL/_ANON_KEY (different
 * Supabase projects), we have to produce a build per target.
 *
 * Usage (called from package.json scripts, not by hand):
 *   node scripts/swap-build-env.mjs prod
 *   node scripts/swap-build-env.mjs dev
 */
import { copyFileSync, existsSync } from "node:fs";

const target = process.argv[2];
if (!target || !["prod", "dev"].includes(target)) {
  console.error("Usage: swap-build-env.mjs <prod|dev>");
  process.exit(1);
}

const src = `.env.build.${target}`;
const dest = ".env.production";

if (!existsSync(src)) {
  console.error(`[swap-build-env] source file ${src} not found`);
  process.exit(1);
}

copyFileSync(src, dest);
console.log(`[swap-build-env] ${src} -> ${dest} (target: ${target})`);
