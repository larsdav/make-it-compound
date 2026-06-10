/**
 * Mobile Tailwind config (NativeWind v4 → Tailwind 3 syntax).
 *
 * The web app uses Tailwind 4 with CSS-based config (app/globals.css
 * `@theme`) — these brand tokens are an exact mirror of that block. The
 * semantic aliases (background/foreground/primary/accent) map onto the same
 * five brand values so screens read like the web app; they introduce no new
 * colors. Update BOTH files if the brand palette ever changes.
 */

/** @type {import('tailwindcss').Config} */
module.exports = {
  content: ["./app/**/*.{ts,tsx}", "./components/**/*.{ts,tsx}"],
  presets: [require("nativewind/preset")],
  theme: {
    extend: {
      colors: {
        brand: {
          green: "#085041",
          gold: "#EF9F27",
          cream: "#FAF8F4",
          black: "#1A1A18",
          "green-light": "#F0F7F4",
        },
        // Semantic aliases — same palette, web-parity naming.
        background: "#FAF8F4",
        foreground: "#1A1A18",
        primary: "#085041",
        accent: "#EF9F27",
        surface: "#FFFFFF",
        muted: "#F0F7F4",
        "muted-foreground": "#6B7069",
        danger: "#B3261E",
        warning: "#B45309",
        success: "#085041",
        border: "#E5E2DA",
      },
      fontFamily: {
        sans: ["Inter"],
      },
    },
  },
  plugins: [],
};
