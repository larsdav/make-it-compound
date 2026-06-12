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
const CDIV   = c(0x2298); // ⊘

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
  // Circled division slash ⊘: UTF-8 (E2 8A 98) → CP1252 (â Š ˜)
  [A_HAT + c(0x0160) + c(0x02DC), CDIV],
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

// ── Generic 4-byte emoji repair ──────────────────────────────────────────────
// Emoji are 4-byte UTF-8 (F0 9F xx yy). Misdecoded as CP1252 they become
// "ð" (0xF0) + three chars — e.g. 💳 → "ð" "Ÿ" "’" "³". The FIXES table
// can't enumerate every emoji, so reverse the damage generically: map each
// of the three trailing chars back to its CP1252 byte, reassemble the
// 4-byte sequence, and decode it as UTF-8.
const ETH = c(0xF0); // ð — the head byte of every 4-byte UTF-8 sequence

// CP1252 0x80–0x9F → Unicode (the printable subset; 0x81/8D/8F/90/9D are
// unmapped in CP1252 and never appear in mojibake text).
const CP1252_HIGH = {
  0x20AC: 0x80, 0x201A: 0x82, 0x0192: 0x83, 0x201E: 0x84, 0x2026: 0x85,
  0x2020: 0x86, 0x2021: 0x87, 0x02C6: 0x88, 0x2030: 0x89, 0x0160: 0x8A,
  0x2039: 0x8B, 0x0152: 0x8C, 0x017D: 0x8E, 0x2018: 0x91, 0x2019: 0x92,
  0x201C: 0x93, 0x201D: 0x94, 0x2022: 0x95, 0x2013: 0x96, 0x2014: 0x97,
  0x02DC: 0x98, 0x2122: 0x99, 0x0161: 0x9A, 0x203A: 0x9B, 0x0153: 0x9C,
  0x017E: 0x9E, 0x0178: 0x9F,
};

/** Unicode char (as misdecoded) → original byte, or null if not plausible. */
function cp1252Byte(ch) {
  const cp = ch.codePointAt(0);
  if (cp >= 0xA0 && cp <= 0xFF) return cp;          // Latin-1 range: identity
  return CP1252_HIGH[cp] ?? null;
}

function fixEmojiMojibake(text) {
  if (!text.includes(ETH)) return text;
  let out = "";
  for (let i = 0; i < text.length; i++) {
    if (text[i] === ETH && i + 3 < text.length) {
      const b1 = cp1252Byte(text[i + 1]);
      const b2 = cp1252Byte(text[i + 2]);
      const b3 = cp1252Byte(text[i + 3]);
      // Valid UTF-8 continuation bytes are 0x80–0xBF.
      const cont = (b) => b !== null && b >= 0x80 && b <= 0xBF;
      if (cont(b1) && cont(b2) && cont(b3)) {
        const decoded = Buffer.from([0xF0, b1, b2, b3]).toString("utf8");
        // Buffer.toString never throws — a bad sequence yields U+FFFD.
        if (!decoded.includes("�")) {
          out += decoded;
          i += 3;
          continue;
        }
      }
    }
    out += text[i];
  }
  return out;
}

const EXTENSIONS = ["ts", "tsx", "js", "jsx", "mjs", "md", "json", "css", "html", "sql"];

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
  changed = fixEmojiMojibake(changed);
  if (changed !== content) {
    writeFileSync(f, changed, "utf8");
    touched++;
    console.log(`  ${f}`);
  }
}

console.log(`\nFixed ${touched} files.`);
