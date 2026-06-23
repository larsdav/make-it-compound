// Compile a standalone Tailwind v4 stylesheet for the design-system bundle.
//
// The real app styles components/ui/* with Tailwind utilities resolved against
// the @theme block in app/globals.css. The claude.ai/design bundle has no build
// step, so we pre-compile a sheet containing exactly the utilities those
// components (and their authored previews) use, with the full brand token set.
//
// Approach: take app/globals.css verbatim (all brand tokens + base styles),
// switch Tailwind to explicit content detection (source(none) + @source scoped
// to the synced surface), drop the typography plugin (the primitives don't use
// prose), and run it through the repo's own @tailwindcss/postcss so the output
// matches production exactly.
//
// Run from the repo root: node .design-sync/build-css.mjs
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const cacheDir = resolve(repoRoot, ".design-sync/.cache");
mkdirSync(cacheDir, { recursive: true });

let css = readFileSync(resolve(repoRoot, "app/globals.css"), "utf8");

// Explicit content detection scoped to the synced surface (otherwise Tailwind
// would scan the entire repo, which is slow and pulls in unrelated utilities).
css = css.replace(/@import\s+"tailwindcss"\s*;/, '@import "tailwindcss" source(none);');
// The typography plugin isn't used by the ui primitives — drop it so we don't
// need it on the converter's resolution path.
css = css.replace(/@plugin\s+"@tailwindcss\/typography"\s*;\s*\n/, "");

// Because @theme is `inline`, Tailwind bakes hex into utilities and the scoped
// compile only emits classes the components actually use. A design agent
// composing its own layout needs a known brand vocabulary that resolves, so we
// force-generate a curated brand utility set via @source inline(...). This is
// the published class palette the conventions header documents.
const safelist = [
  // Brand + legacy brand-* color families (bg / text / border).
  '@source inline("{bg,text,border}-brand-{green,gold,gold-light,black,cream,green-light}");',
  '@source inline("{bg,text,border}-{evergreen,pine,gold,gold-light,gold-deep,mint,ink,sage,paper,offwhite}");',
  // Status families, incl. their -soft surface tints.
  '@source inline("{bg,text,border}-{success,warning,danger}");',
  '@source inline("bg-{success,warning,danger}-soft");',
  // Dark-mode ink surface scale + accents (class-based dark: variant — the
  // portal toggles a `.dark` ancestor; these are how an agent composes a dark
  // surface around the components, which themselves already carry dark: classes).
  '@source inline("{bg,border}-ink-{950,900,850,800,750,700,650,600,500,400,300}");',
  '@source inline("{bg,text}-{pine-deep,mint,ink-50}");',
  '@source inline("dark:{bg,border}-ink-{950,900,850,800,750,700,650,600,500,400,300}");',
  '@source inline("dark:{bg,text}-{pine-deep,mint,ink-50}");',
].join("\n");

const sources = [
  '@source "../../components/ui";',
  // Synced components that live outside components/ui (Tooltip, ThemeToggle +
  // its ThemeProvider, PageHero).
  '@source "../../components/portal/Tooltip.tsx";',
  '@source "../../components/portal/ThemeToggle.tsx";',
  '@source "../../components/portal/ThemeProvider.tsx";',
  '@source "../../components/layout/PageHero.tsx";',
  '@source "../shims";',
  '@source "../previews";',
  safelist,
].join("\n");
// @source paths are resolved relative to the input CSS file, which lives in
// .design-sync/.cache/.
css = css.replace(/(@custom-variant[^\n]*\n)/, `$1${sources}\n`);

const inputPath = resolve(cacheDir, "tw-input.css");
writeFileSync(inputPath, css);

const { default: postcss } = await import("postcss");
const { default: tailwind } = await import("@tailwindcss/postcss");

const result = await postcss([tailwind()]).process(readFileSync(inputPath, "utf8"), {
  from: inputPath,
});

const outPath = resolve(cacheDir, "ds-styles.css");
writeFileSync(outPath, result.css);
console.error(`build-css: wrote ${outPath} (${(result.css.length / 1024).toFixed(0)} KB)`);
