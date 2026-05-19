#!/usr/bin/env node
/**
 * One-shot script to fix mojibake from a Windows-1252 / UTF-8 round-trip.
 * Run: `node scripts/fix-mojibake.mjs`
 *
 * Each rule pairs the bad byte/char sequence with its corrected character.
 * All strings are built from char codes so the source file itself can never
 * trigger a self-rewrite when this script is processed by the bundler later.
 */

import { readFileSync, writeFileSync } from "node:fs";
import { execSync } from "node:child_process";

// Helpers
const c = (n) => String.fromCharCode(n);
const s = (...codes) => codes.map(c).join("");

// Building blocks
const A_HAT      = c(0xE2);    // â
const EURO       = c(0x20AC);  // €
const A_TIL_BIG  = c(0xC3);    // Ã (Latin-1 head byte)

const RSQUO  = c(0x2019); // '
const LDQUO  = c(0x201C); // "
const RDQUO  = c(0x201D); // "
const ENDASH = c(0x2013); // –
const EMDASH = c(0x2014); // —
const HELLIP = c(0x2026); // …
const BULLET = c(0x2022); // •
const RARR   = c(0x2192); // →
const TIMES  = c(0x00D7); // ×

// "â€" prefix — appears for ANY misdecoded CP1252 high-punctuation char
const Ax = A_HAT + EURO;

// FIXES: [bad sequence, replacement]
// Order matters — match longer sequences first.
const FIXES = [
  // Right single quote: UTF-8 (E2 80 99) → CP1252 (â € ™ = U+2122)
  [Ax + c(0x2122), RSQUO],
  // Em dash: UTF-8 (E2 80 94) → CP1252 (â € " = U+201D)
  [Ax + RDQUO, EMDASH],
  // En dash: UTF-8 (E2 80 93) → CP1252 (â € " = U+201C)
  // Many files will have this round-tripped: be conservative, only convert
  // when it appears next to non-quote chars. We map blindly here; if a real
  // "left curly quote" sequence existed, it would also start with Ax+U+201C —
  // but that combo is vanishingly rare in source code.
  [Ax + LDQUO, ENDASH],
  // Ellipsis: UTF-8 (E2 80 A6) → CP1252 (â € ¦)
  [Ax + c(0xA6), HELLIP],
  // Bullet: UTF-8 (E2 80 A2) → CP1252 (â € ¢)
  [Ax + c(0xA2), BULLET],
  // Right arrow: UTF-8 (E2 86 92) → CP1252 (â † ')
  [A_HAT + c(0x2020) + RSQUO, RARR],
  // Already-half-decoded form sometimes seen: literal "â€" + ASCII "
  [Ax + c(0x22), EMDASH],
  // Multiplication / close: UTF-8 (C3 97) → CP1252 (Ã —)
  [A_TIL_BIG + c(0x2014), TIMES], // EMDASH was already produced by an earlier pass!
  [A_TIL_BIG + c(0x97), TIMES],   // Original form: Ã + 0x97
  // Common accented letters (Latin-1 mojibake: Ã + low byte)
  [A_TIL_BIG + c(0xA9), c(0xE9)], // Ã© → é
  [A_TIL_BIG + c(0xA8), c(0xE8)], // Ã¨ → è
  [A_TIL_BIG + c(0xA0), c(0xE0)], // Ã  → à
  [A_TIL_BIG + c(0xA1), c(0xE1)], // Ã¡ → á
  [A_TIL_BIG + c(0xAD), c(0xED)], // Ã­ → í
  [A_TIL_BIG + c(0xB3), c(0xF3)], // Ã³ → ó
  [A_TIL_BIG + c(0xBA), c(0xFA)], // Ãº → ú
  [A_TIL_BIG + c(0xB1), c(0xF1)], // Ã± → ñ
  [A_TIL_BIG + c(0xBC), c(0xFC)], // Ã¼ → ü
  [A_TIL_BIG + c(0xB6), c(0xF6)], // Ã¶ → ö
  [A_TIL_BIG + c(0xA4), c(0xE4)], // Ã¤ → ä
];

const EXTENSIONS = ["ts", "tsx", "js", "jsx", "mjs", "md", "json", "css", "html"];

const files = execSync("git ls-files", { encoding: "utf8" })
  .trim()
  .split("\n")
  .filter(Boolean)
  .filter((f) => EXTENSIONS.some((e) => f.endsWith("." + e)))
  .filter((f) => !f.startsWith("scripts/fix-mojibake")); // never rewrite self

let touched = 0;

for (const f of files) {
  let content;
  try {
    content = readFileSync(f, "utf8");
  } catch {
    continue;
  }
  let changed = content;
  for (const [bad, good] of FIXES) {
    if (!changed.includes(bad)) continue;
    changed = changed.split(bad).join(good);
  }
  if (changed !== content) {
    writeFileSync(f, changed, "utf8");
    touched++;
    console.log(`  ${f}`);
  }
}

console.log(`\nFixed ${touched} files.`);
