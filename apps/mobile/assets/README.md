# App icons & splash

The SVG sources in this directory are the design source of truth. EAS
Build expects **PNG** files at the paths referenced in `app.json`:

- `assets/icon.png`              — 1024 × 1024, square, no transparency
- `assets/splash.png`            — at least 1242 × 2688 (iPhone 14 Pro Max), can be larger
- `assets/adaptive-icon.png`     — 1024 × 1024, Android adaptive foreground (transparent edges)
- `assets/notification-icon.png` — 96 × 96, monochrome (white on transparent) for Android

## Generate the PNGs

You need `sharp` or any SVG → PNG tool. The simplest is npx + sharp:

```bash
cd apps/mobile/assets
npx sharp-cli@latest -i icon.svg              -o icon.png              resize 1024 1024
npx sharp-cli@latest -i splash.svg            -o splash.png            resize 1242 2688
npx sharp-cli@latest -i adaptive-icon.svg     -o adaptive-icon.png     resize 1024 1024
npx sharp-cli@latest -i notification-icon.svg -o notification-icon.png resize 96 96
```

Or use the macOS Preview app (Export As → PNG, set dimensions in the
sidebar).

Or use ImageMagick:
```bash
convert -background "#085041" icon.svg -resize 1024x1024 icon.png
convert -background "#085041" splash.svg -resize 1242x2688 splash.png
convert -background none adaptive-icon.svg -resize 1024x1024 adaptive-icon.png
convert -background none notification-icon.svg -resize 96x96 notification-icon.png
```

## Why not check in the PNGs?

The PNGs are binary artifacts derived from the SVG sources — keeping
them out of git keeps the repo smaller and prevents the source-of-truth
drift that happens when someone edits the PNG without re-running
generation. EAS Build runs in CI; add a `prebuild` step that runs the
conversion if you want fully-automated icons.

## Replacing the design

These are placeholder marks — a stylized "C" with a brand-gold growth
arrow inside, on the brand-green background. Update the SVGs and
re-run the conversion. The Apple Human Interface Guidelines forbid
text-only marks at this size, and Play Console wants the same shape
under their 81 × 81 dp safe-zone, so any redesign needs to keep the
mark inside roughly the center 70% of the canvas.
