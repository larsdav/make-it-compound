// Dynamic social-share card for blog posts. Next's `opengraph-image`
// file convention auto-emits the `og:image` + `twitter:image` tags for
// this route segment, pointing at .../blog/<slug>/opengraph-image.
//
// Why this exists: generateMetadata only sets an og:image when the post
// has a Sanity `mainImage`. Posts without one used to fall back to the
// generic static /og-image.png (no title). This route renders a branded
// card WITH the post title for every post, so shared links always look
// intentional.
//
// Runtime note: this runs `next/og` (Satori + resvg) inside the Worker,
// but ONLY when a crawler fetches the image URL — never on normal page
// render. `revalidate` caches the PNG so repeat crawls are free. Matches
// the brand styling of scripts/gen-og-image.mjs (the static default card).
import { ImageResponse } from "next/og";
import { client } from "@/lib/sanity";
import { BRAND_COLORS, SITE_TAGLINE } from "@/lib/constants";

// No `runtime = "edge"` export: under OpenNext the whole worker is already
// the Cloudflare runtime, and an explicit edge segment trips OpenNext's
// bundling. The default (nodejs) path runs next/og fine in the Worker —
// scripts/gen-og-image.mjs already proves ImageResponse works here.

// Cache the generated PNG for an hour — same cadence as the post page's
// `revalidate`. Crawlers (Slack/Twitter/FB/LinkedIn) re-fetch on share,
// so this keeps the Worker from re-rendering on every unfurl.
export const revalidate = 3600;

export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

// Keep the visible title bounded so very long headlines don't overflow
// the card or shrink the font awkwardly.
function clampTitle(title: string): string {
  const MAX = 110;
  if (title.length <= MAX) return title;
  return `${title.slice(0, MAX - 1).trimEnd()}…`;
}

export default async function Image({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;

  const post: { title: string; categories: string[] | null } | null =
    await client.fetch(
      `*[_type == "post" && slug.current == $slug][0] {
        title,
        "categories": categories[]->title
      }`,
      { slug },
      { cache: "force-cache" }
    );

  const title = post?.title ?? "Make It Compound";
  const category = post?.categories?.[0] ?? null;

  return new ImageResponse(
    (
      <div
        style={{
          width: "1200px",
          height: "630px",
          display: "flex",
          flexDirection: "column",
          justifyContent: "space-between",
          padding: "80px",
          backgroundColor: BRAND_COLORS.green,
          color: BRAND_COLORS.white,
          fontFamily: "sans-serif",
        }}
      >
        {/* Brand eyebrow + optional category pill */}
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
          }}
        >
          <div
            style={{
              display: "flex",
              fontSize: 28,
              letterSpacing: 4,
              textTransform: "uppercase",
              color: BRAND_COLORS.gold,
              fontWeight: 700,
            }}
          >
            Make It Compound
          </div>
          {category ? (
            <div
              style={{
                display: "flex",
                fontSize: 24,
                fontWeight: 700,
                color: BRAND_COLORS.gold,
                backgroundColor: "rgba(239,159,39,0.15)",
                padding: "8px 22px",
                borderRadius: "999px",
              }}
            >
              {category}
            </div>
          ) : null}
        </div>

        {/* Post title */}
        <div
          style={{
            display: "flex",
            fontSize: title.length > 70 ? 60 : 76,
            fontWeight: 800,
            lineHeight: 1.08,
            maxWidth: "1040px",
          }}
        >
          {clampTitle(title)}
        </div>

        {/* Tagline footer */}
        <div
          style={{
            display: "flex",
            fontSize: 30,
            color: "rgba(255,255,255,0.85)",
          }}
        >
          {SITE_TAGLINE}
        </div>
      </div>
    ),
    size
  );
}
