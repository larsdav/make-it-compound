// ─────────────────────────────────────────────────────────────────────────────
// Make It Compound — Canonical Brand Tokens
// Visual spec: /public/brand/brand-sheet.html (mirrored from /logo).
//
// Color token sources — keep these in sync:
//   1. packages/shared/brand.ts  (this file — canonical source of truth)
//   2. lib/brand.ts              (exact mirror — web server code, charts, emails, PDFs)
//   3. app/globals.css           (@theme / CSS custom properties — derived from lib/brand.ts)
//   4. mobile/tailwind.config.js (NativeWind class names — derived from this file)
//
// SYNC RULE: Edit packages/shared/brand.ts first. Then mirror the change to lib/brand.ts.
// Then update app/globals.css CSS variables. Then update mobile/tailwind.config.js if
// class name mappings are affected.
//
// DARK MODE NOTE (resolved 2026-06-11): Both web and mobile dark mode use the INK
// surface scale (ink950–ink300 primitives). Surfaces are near-neutral dark with a faint
// green undertone. Brand greens (Pine, Mint) and Gold are accent colors on these surfaces —
// not the surfaces themselves. The deep-evergreen values (deepEvergreen1/2) remain in the
// brand primitives for use in: marketing hero gradients, footer backgrounds, email headers,
// and the pricing page highlighted plan card. They are NOT used as dark mode app surfaces.
//
// MARKETING SITE: Always light mode. darkTokens do not affect any marketing page.
// Dark mode is only active in /app/*, /coach/*, /admin/* (web) and the mobile app
// when the user has enabled it in Settings > Appearance.
//
// Do not modify individual values without updating brand-sheet.html to match.
// ─────────────────────────────────────────────────────────────────────────────

export const brand = {
  // ── Primitives (from brand sheet) ──────────────────────────────────────────
  evergreen: "#0E5A41",
  pine: "#1C8A64",
  gold: "#D9952B",
  goldLight: "#F2BD55",
  /** Darkened gold for TEXT on light backgrounds — flat gold (#D9952B) fails
   *  4.5:1 on white; use gold only for decorative/graphical elements. */
  goldDeep: "#9C6210",
  mint: "#5FC79B",
  ink: "#11281F",
  sage: "#5B7567",
  paper: "#FBFAF4",
  offwhite: "#F4FAF6",
  deepEvergreen1: "#0F624A",
  deepEvergreen2: "#0A3B2B",
  white: "#FFFFFF",
  black: "#000000",

  // ── Tints (derived — backgrounds, badges, hover states) ────────────────────
  evergreenTint10: "#E8F2EE",
  evergreenTint20: "#D1E6DD",
  pineTint10: "#EAF4EF",
  mintTint20: "#DCF4EA",
  goldTint10: "#FDF4E3",
  goldTint20: "#FAE8C0",
  inkTint80: "#3A4D44", // 80% ink — softer heading option
  inkTint60: "#637A6F",

  // ── Dark mode surface scale ─────────────────────────────────────────────────
  // Built from the deep evergreen gradient, stepped for surface hierarchy.
  // Dark mode surfaces are deep green — never generic dark gray.
  dark900: "#070F0B", // absolute darkest — modal backdrops, hero on dark
  dark800: "#0A3B2B", // deepEvergreen2 — page background in dark mode
  dark750: "#0D4734", // alternating sections on dark
  dark700: "#0F624A", // deepEvergreen1 — cards on dark bg
  dark600: "#145C46", // elevated card / input surfaces
  dark500: "#1A6B52",
  dark400: "#1F7A5D",
  dark300: "#2A8F6E", // borders, dividers on dark
  dark200: "#3BA882", // subtle accent borders
  dark100: "#5FC79B", // mint — focus rings, active states on dark

  // ── Dark mode INK surface scale (2026-06-11 dark pivot) ─────────────────────
  // Near-neutral ink with a faint green undertone — dark mode is NOT all-green.
  // Surfaces come from this scale; the brand greens (pine/mint) and gold are
  // accent colors that pop against them. The deep-evergreen scale above remains
  // for decorative/brand surfaces (gradients, heroes, marketing dark sections).
  ink950: "#0A0D0C", // absolute darkest — modal backdrops
  ink900: "#0E1512", // page background
  ink850: "#111A16", // alternate section bg
  ink800: "#151F1B", // card background
  ink750: "#1A2520", // elevated card / popover / bottom sheet
  ink700: "#1F2C27", // input background, skeleton base, progress tracks
  ink650: "#243129", // focused input, skeleton shimmer peak
  ink600: "#2C3B35", // subtle dividers
  ink500: "#3D5049", // visible borders, inactive icons
  ink400: "#536860", // placeholder text, disabled states
  ink300: "#7A9E94", // muted text (use sparingly)
  ink50: "#F0F2F1", // warm near-white — dark-mode primary text
  /** Pine darkened one step — dark-mode primary button fill. Flat pine
   *  (#1C8A64) gives white labels only 4.31:1; this passes 4.5:1 (4.60). */
  pineDeep: "#1A8560",

  // ── Status (independent red scale — never brand greens for errors) ─────────
  danger: "#C0392B",
  dangerSoft: "#FDECEA",
  dangerOnDark: "#EF9A9A",
  dangerOnInk: "#F28B82", // softer red for text/borders on the ink scale
} as const;

// ── Gradients (canonical CSS strings) ──────────────────────────────────────
export const gradients = {
  gold: "linear-gradient(0deg, #D9952B, #F2BD55)",
  deepEvergreen: "linear-gradient(135deg, #0F624A, #0A3B2B)",
  evergreenToDeep: "linear-gradient(160deg, #1C8A64, #0E5A41)",
} as const;

// ─────────────────────────────────────────────────────────────────────────────
// SEMANTIC TOKENS — light mode
// ─────────────────────────────────────────────────────────────────────────────
export const lightTokens = {
  // Backgrounds
  bgPage: brand.paper,
  bgSecondary: brand.offwhite,
  bgCard: brand.white,
  bgCardElevated: brand.white,
  bgInput: brand.offwhite,
  bgInputFocus: brand.white,
  bgBadgeGreen: brand.evergreenTint10,
  bgBadgeGold: brand.goldTint10,
  bgOverlay: "rgba(17, 40, 31, 0.5)", // ink at 50%
  bgSkeleton: brand.evergreenTint10,

  // Hero / dark sections (marketing — always deep evergreen, even light mode)
  bgHeroDark: brand.deepEvergreen2,
  bgSectionDark: brand.deepEvergreen1,

  // Borders
  borderPrimary: "#E7E3D6", // matches brand-sheet card borders
  borderSecondary: "#EDE9DE",
  borderFocus: brand.pine,
  borderError: brand.danger,
  borderDark: "rgba(95, 199, 155, 0.2)", // mint tint for dark-card borders

  // Text
  textPrimary: brand.ink,
  textSecondary: brand.sage,
  textTertiary: brand.inkTint60,
  textDisabled: "#A8B5AF",
  textLink: brand.pine,
  textLinkHover: brand.evergreen,
  textOnDark: brand.paper,
  textOnDarkMuted: "rgba(251, 250, 244, 0.7)",
  textError: brand.danger,
  textSuccess: brand.evergreen,
  textWarning: brand.goldDeep,
  textOnBrand: brand.white,

  // Brand accents
  brandPrimary: brand.evergreen,
  brandSecondary: brand.pine,
  brandAccent: brand.gold,
  brandAccentLight: brand.goldLight,
  brandMint: brand.mint,

  // Buttons
  btnPrimaryBg: brand.evergreen,
  btnPrimaryText: brand.white,
  btnPrimaryHover: "#0B4C37",
  btnSecondaryBorder: brand.evergreen,
  btnSecondaryText: brand.evergreen,
  btnSecondaryHover: brand.evergreenTint10,
  btnGoldBg: brand.gold,
  btnGoldText: brand.white,
  btnGoldHover: "#C4871F",

  // Navigation / tab bar
  navBg: brand.white,
  navBorder: "#E7E3D6",
  navText: brand.ink,
  navTextHover: brand.evergreen,
  tabBarBg: brand.white,
  tabBarBorder: "#E7E3D6",
  tabBarActive: brand.evergreen,
  tabBarInactive: brand.sage,

  // Status / budget
  budgetSafe: brand.evergreen,
  budgetWarning: brand.goldDeep,
  budgetOver: brand.danger,
  budgetSafeBg: brand.evergreenTint10,
  budgetWarningBg: brand.goldTint10,
  budgetOverBg: brand.dangerSoft,

  // Footer (always dark, even in light mode)
  footerBg: brand.deepEvergreen2,
  footerText: brand.paper,
  footerTextMuted: "rgba(251, 250, 244, 0.6)",
  footerBorder: "rgba(95, 199, 155, 0.15)",
} as const;

// ─────────────────────────────────────────────────────────────────────────────
// SEMANTIC TOKENS — dark mode
// ─────────────────────────────────────────────────────────────────────────────
export const darkTokens = {
  // Backgrounds — near-neutral INK scale (faint green undertone). Dark mode
  // is not all-green: surfaces are near-black ink; pine/mint/gold are the
  // accents that pop against them.
  bgPage: brand.ink900,
  bgSecondary: brand.ink850,
  bgCard: brand.ink800,
  bgCardElevated: brand.ink750,
  bgInput: brand.ink700,
  bgInputFocus: brand.ink650,
  bgBadgeGreen: "rgba(95, 199, 155, 0.12)",
  bgBadgeGold: "rgba(242, 189, 85, 0.12)",
  bgOverlay: "rgba(10, 13, 12, 0.82)",
  bgSkeleton: brand.ink700,

  bgHeroDark: brand.ink950,
  bgSectionDark: brand.ink900,

  // Borders — low-alpha white; defines structure without adding more green
  borderPrimary: "rgba(255, 255, 255, 0.08)",
  borderSecondary: "rgba(255, 255, 255, 0.05)",
  borderFocus: brand.mint, // green appears only on focus
  borderError: brand.dangerOnInk,
  borderDark: "rgba(255, 255, 255, 0.07)",

  // Text — warm near-white family, not pure white
  textPrimary: brand.ink50,
  textSecondary: "rgba(240, 242, 241, 0.65)",
  textTertiary: "rgba(240, 242, 241, 0.4)",
  textDisabled: brand.ink400,
  textLink: brand.mint,
  textLinkHover: brand.goldLight,
  textOnDark: brand.ink50,
  textOnDarkMuted: "rgba(240, 242, 241, 0.65)",
  textError: brand.dangerOnInk,
  textSuccess: brand.mint,
  textWarning: brand.goldLight, // gold warning — distinctive, premium
  textOnBrand: brand.white,

  // Brand accents — mint is primary interactive; gold is its equal partner
  // on dark (not just a warning color).
  brandPrimary: brand.mint,
  brandSecondary: brand.pine,
  brandAccent: brand.goldLight,
  brandAccentLight: brand.goldLight,
  brandMint: brand.mint,

  // Buttons — pineDeep (not flat pine): white labels need 4.5:1
  btnPrimaryBg: brand.pineDeep,
  btnPrimaryText: brand.white,
  btnPrimaryHover: brand.evergreen,
  btnSecondaryBorder: brand.mint,
  btnSecondaryText: brand.mint,
  btnSecondaryHover: "rgba(95, 199, 155, 0.1)",
  btnGoldBg: brand.gold,
  btnGoldText: brand.white,
  btnGoldHover: brand.goldLight,

  // Navigation / tab bar — tab bar matches the page (no floating-shelf
  // effect); the header sits slightly lifted on the card surface.
  navBg: brand.ink800,
  navBorder: "rgba(255, 255, 255, 0.07)",
  navText: brand.ink50,
  navTextHover: brand.mint,
  tabBarBg: brand.ink900,
  tabBarBorder: "rgba(255, 255, 255, 0.07)",
  tabBarActive: brand.mint,
  tabBarInactive: "rgba(240, 242, 241, 0.35)",

  // Status / budget — green = safe, gold = warning, soft red = over
  budgetSafe: brand.mint,
  budgetWarning: brand.goldLight,
  budgetOver: brand.dangerOnInk,
  budgetSafeBg: "rgba(95, 199, 155, 0.1)",
  budgetWarningBg: "rgba(242, 189, 85, 0.12)",
  budgetOverBg: "rgba(242, 139, 130, 0.1)",

  // Footer — blends into the page rather than contrasting
  footerBg: brand.ink950,
  footerText: brand.ink50,
  footerTextMuted: "rgba(240, 242, 241, 0.5)",
  footerBorder: "rgba(255, 255, 255, 0.08)",
} as const;

export type BrandTokens = typeof lightTokens;
export type BrandTokenKey = keyof BrandTokens;

export const tokens = {
  light: lightTokens,
  dark: darkTokens,
  brand,
  gradients,
} as const;
