/**
 * Typography scale — mirrors the web's Inter hierarchy. Weight is carried by
 * the font *family* (see theme/fonts.ts), never by `fontWeight`, because on
 * Android fontWeight cannot switch between separately-bundled font files.
 *
 * When you need a one-off weight on top of a base token, compose with another
 * token (e.g. `[typography.caption, typography.weightSemibold]`) rather than
 * adding an inline `fontWeight` — that keeps the rendered weight correct on
 * both platforms.
 */

import { type TextStyle } from "react-native";
import { fontFamily } from "./fonts";

export const typography: Record<string, TextStyle> = {
  display: {
    fontFamily:   fontFamily.bold,
    fontSize:     32,
    lineHeight:   38,
    letterSpacing: -0.6,
  },
  h1: {
    fontFamily:   fontFamily.bold,
    fontSize:     24,
    lineHeight:   30,
    letterSpacing: -0.4,
  },
  h2: {
    fontFamily:   fontFamily.semibold,
    fontSize:     18,
    lineHeight:   24,
    letterSpacing: -0.2,
  },
  h3: {
    fontFamily:   fontFamily.semibold,
    fontSize:     16,
    lineHeight:   22,
    letterSpacing: -0.1,
  },
  body: {
    fontFamily:   fontFamily.regular,
    fontSize:     15,
    lineHeight:   22,
  },
  bodyEmphasised: {
    fontFamily:   fontFamily.semibold,
    fontSize:     15,
    lineHeight:   22,
  },
  caption: {
    fontFamily:   fontFamily.regular,
    fontSize:     13,
    lineHeight:   18,
  },
  captionStrong: {
    fontFamily:   fontFamily.semibold,
    fontSize:     13,
    lineHeight:   18,
  },
  // Section eyebrow / overline — uppercase, tracked-out, like the web's
  // gold PageHeader eyebrow and the stat-strip column labels.
  overline: {
    fontFamily:    fontFamily.bold,
    fontSize:      11,
    lineHeight:    14,
    letterSpacing: 1.1,
    textTransform: "uppercase",
  },
  mono: {
    fontFamily:  fontFamily.medium,
    fontSize:    14,
    fontVariant: ["tabular-nums"],
  },
  // Composable weight helpers (apply on top of a size token).
  weightRegular:  { fontFamily: fontFamily.regular },
  weightMedium:   { fontFamily: fontFamily.medium },
  weightSemibold: { fontFamily: fontFamily.semibold },
  weightBold:     { fontFamily: fontFamily.bold },
};
