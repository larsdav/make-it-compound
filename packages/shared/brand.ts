// ─────────────────────────────────────────────────────────────────────────────
// Make It Compound — Canonical Brand Tokens
// Single source of truth for all color values across web and mobile.
// Visual spec: /public/brand/brand-sheet.html (mirrored from /logo).
//
// KEEP IN SYNC (update all four together — they cannot import each other):
//   1. lib/brand.ts (web TS — server code, charts, emails, PDFs)
//   2. this file (identical mirror of lib/brand.ts — mobile imports it via
//      @compound/shared; mobile/ is not a workspace so it can't reach lib/)
//   3. app/globals.css `@theme` block (Tailwind v4 CSS config)
//   4. mobile/tailwind.config.js (NativeWind/Tailwind-3 config)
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

  // ── Status (independent red scale — never brand greens for errors) ─────────
  danger: "#C0392B",
  dangerSoft: "#FDECEA",
  dangerOnDark: "#EF9A9A",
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
  // Backgrounds — deep evergreen scale, NOT generic dark grays
  bgPage: brand.dark800,
  bgSecondary: brand.dark750,
  bgCard: brand.dark700,
  bgCardElevated: brand.dark600,
  bgInput: brand.dark500,
  bgInputFocus: brand.dark400,
  bgBadgeGreen: "rgba(28, 138, 100, 0.2)",
  bgBadgeGold: "rgba(217, 149, 43, 0.2)",
  bgOverlay: "rgba(7, 15, 11, 0.75)",
  bgSkeleton: brand.dark600,

  bgHeroDark: brand.dark900,
  bgSectionDark: brand.dark800,

  // Borders — green-tinted, not gray
  borderPrimary: brand.dark300,
  borderSecondary: brand.dark200,
  borderFocus: brand.mint,
  borderError: "#E57373",
  borderDark: brand.dark300,

  // Text — warm off-white family, not pure white
  textPrimary: brand.paper,
  textSecondary: "rgba(251, 250, 244, 0.7)",
  textTertiary: "rgba(251, 250, 244, 0.45)",
  textDisabled: brand.dark200,
  textLink: brand.mint,
  textLinkHover: brand.goldLight,
  textOnDark: brand.paper,
  textOnDarkMuted: "rgba(251, 250, 244, 0.7)",
  textError: brand.dangerOnDark,
  textSuccess: brand.mint,
  textWarning: brand.goldLight,
  textOnBrand: brand.white,

  // Brand accents — shifted for legibility on dark surfaces.
  // Pine (not evergreen) is primary on dark: evergreen on #0A3B2B fails 4.5:1.
  brandPrimary: brand.mint,
  brandSecondary: brand.pine,
  brandAccent: brand.goldLight,
  brandAccentLight: brand.goldLight,
  brandMint: brand.mint,

  // Buttons
  btnPrimaryBg: brand.pine,
  btnPrimaryText: brand.white,
  btnPrimaryHover: brand.evergreen,
  btnSecondaryBorder: brand.mint,
  btnSecondaryText: brand.mint,
  btnSecondaryHover: "rgba(95, 199, 155, 0.1)",
  btnGoldBg: brand.gold,
  btnGoldText: brand.white,
  btnGoldHover: brand.goldLight,

  // Navigation / tab bar
  navBg: brand.dark800,
  navBorder: brand.dark300,
  navText: brand.paper,
  navTextHover: brand.mint,
  tabBarBg: brand.dark800,
  tabBarBorder: brand.dark300,
  tabBarActive: brand.mint,
  tabBarInactive: "rgba(251, 250, 244, 0.4)",

  // Status / budget
  budgetSafe: brand.mint,
  budgetWarning: brand.goldLight,
  budgetOver: brand.dangerOnDark,
  budgetSafeBg: "rgba(95, 199, 155, 0.15)",
  budgetWarningBg: "rgba(242, 189, 85, 0.15)",
  budgetOverBg: "rgba(239, 154, 154, 0.15)",

  // Footer — blends into the page rather than contrasting
  footerBg: brand.dark900,
  footerText: brand.paper,
  footerTextMuted: "rgba(251, 250, 244, 0.5)",
  footerBorder: brand.dark300,
} as const;

export type BrandTokens = typeof lightTokens;
export type BrandTokenKey = keyof BrandTokens;

export const tokens = {
  light: lightTokens,
  dark: darkTokens,
  brand,
  gradients,
} as const;
