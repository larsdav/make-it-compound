// One-off generator for the default social card (public/og-image.png).
// Re-run with `node scripts/gen-og-image.mjs` if the brand line or tagline
// changes. Output is a static 1200x630 PNG referenced by app/layout.tsx
// openGraph.images — keeping it static avoids running next/og in the
// Cloudflare worker at request time.
import { ImageResponse } from "next/og.js";
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT = join(__dirname, "..", "public", "og-image.png");

const GREEN = "#085041";
const GOLD = "#EF9F27";

const el = {
  type: "div",
  props: {
    style: {
      width: "1200px",
      height: "630px",
      display: "flex",
      flexDirection: "column",
      justifyContent: "center",
      padding: "80px",
      backgroundColor: GREEN,
      color: "#FFFFFF",
      fontFamily: "sans-serif",
    },
    children: [
      {
        type: "div",
        props: {
          style: {
            display: "flex",
            fontSize: 28,
            letterSpacing: 4,
            textTransform: "uppercase",
            color: GOLD,
            fontWeight: 700,
            marginBottom: 28,
          },
          children: "Make It Compound",
        },
      },
      {
        type: "div",
        props: {
          style: {
            display: "flex",
            fontSize: 76,
            fontWeight: 800,
            lineHeight: 1.05,
            maxWidth: "960px",
          },
          children: "The budgeting app built for financial coaches.",
        },
      },
      {
        type: "div",
        props: {
          style: {
            display: "flex",
            marginTop: 40,
            fontSize: 32,
            color: "rgba(255,255,255,0.85)",
          },
          children: "Live, read-only client data · Encrypted session notes",
        },
      },
    ],
  },
};

const res = new ImageResponse(el, { width: 1200, height: 630 });
const buf = Buffer.from(await res.arrayBuffer());
writeFileSync(OUT, buf);
console.log(`Wrote ${OUT} (${buf.length} bytes)`);
