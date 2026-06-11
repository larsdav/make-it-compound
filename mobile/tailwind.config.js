/**
 * Mobile Tailwind config (NativeWind v4 → Tailwind 3 syntax).
 *
 * Brand tokens are an exact literal mirror of packages/shared/brand.ts
 * (the canonical source of truth; visual spec /logo/brand-sheet.html).
 * This file is loaded by plain Node so it cannot require the TS token file —
 * sync order on any palette change: packages/shared/brand.ts → lib/brand.ts
 * → app/globals.css → this file.
 *
 * The legacy semantic aliases (background/foreground/primary/accent/…) map
 * onto the new palette: green→evergreen #0E5A41, gold→#D9952B,
 * cream→paper #FBFAF4, black→ink #11281F, green-light→offwhite #F4FAF6.
 */

/** @type {import('tailwindcss').Config} */
module.exports = {
  content: ["./app/**/*.{ts,tsx}", "./components/**/*.{ts,tsx}"],
  presets: [require("nativewind/preset")],
  darkMode: "class",
  theme: {
    extend: {
      colors: {
        // ── Brand primitives (2026-06-11 brand sheet) ──────────────────────
        evergreen: "#0E5A41",
        pine: "#1C8A64",
        gold: "#D9952B",
        "gold-light": "#F2BD55",
        "gold-deep": "#9C6210",
        mint: "#5FC79B",
        sage: "#5B7567",
        paper: "#FBFAF4",
        offwhite: "#F4FAF6",
        // Deep-evergreen scale — DECORATIVE brand surfaces only (gradients,
        // heroes, featured cards). Dark-mode UI surfaces use the ink scale.
        dark: {
          900: "#070F0B",
          800: "#0A3B2B",
          750: "#0D4734",
          700: "#0F624A",
          600: "#145C46",
          500: "#1A6B52",
          400: "#1F7A5D",
          300: "#2A8F6E",
          200: "#3BA882",
          100: "#5FC79B",
        },
        // Ink: DEFAULT is the brand text primitive; the numbered steps are the
        // dark-mode INK surface scale (2026-06-11 pivot) — near-neutral with
        // a faint green undertone; mirrors packages/shared/brand.ts ink*.
        // Brand greens/gold are accents on these surfaces, not the surfaces.
        ink: {
          DEFAULT: "#11281F",
          950: "#0A0D0C",
          900: "#0E1512",
          850: "#111A16",
          800: "#151F1B",
          750: "#1A2520",
          700: "#1F2C27",
          650: "#243129",
          600: "#2C3B35",
          500: "#3D5049",
          400: "#536860",
          300: "#7A9E94",
          50: "#F0F2F1", // warm near-white — dark-mode primary text
        },
        // Pine darkened one step — dark-mode primary button fill (white
        // labels on flat pine fail 4.5:1).
        "pine-deep": "#1A8560",
        // Legacy brand-* names, remapped to the new palette.
        brand: {
          green: "#0E5A41",
          gold: "#D9952B",
          "gold-light": "#F2BD55",
          cream: "#FBFAF4",
          black: "#11281F",
          "green-light": "#F4FAF6",
        },
        // Semantic aliases — theme-aware. These resolve through CSS variables
        // injected by ThemeProvider (contexts/ThemeContext.tsx) via
        // NativeWind vars(), so bg-background / text-foreground / etc. flip
        // automatically between light and the near-neutral ink dark theme.
        // Light values: background #FBFAF4, foreground #11281F, primary
        // #0E5A41, accent #D9952B, surface #FFFFFF, muted #F4FAF6,
        // muted-foreground #5B7567, danger #C0392B, warning #9C6210,
        // success #0E5A41, border #E7E3D6. Dark values come from
        // packages/shared/brand.ts darkTokens (ink surfaces, mint/gold
        // accents). NOTE: opacity modifiers
        // (e.g. bg-primary/50) don't work on var()-backed tokens — use a
        // dedicated token instead.
        background: "var(--color-background)",
        foreground: "var(--color-foreground)",
        primary: "var(--color-primary)",
        accent: "var(--color-accent)",
        surface: "var(--color-surface)",
        muted: "var(--color-muted)",
        "muted-foreground": "var(--color-muted-foreground)",
        danger: "var(--color-danger)",
        warning: "var(--color-warning)",
        success: "var(--color-success)",
        border: "var(--color-border)",
      },
      fontFamily: {
        sans: ["Inter"],
      },
    },
  },
  plugins: [],
};
