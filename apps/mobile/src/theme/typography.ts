/**
 * Typography scale — kept compact, matches the web layout's hierarchy.
 * Native system font by default; loading Inter via expo-font is a future
 * polish item.
 */

import { Platform, type TextStyle } from "react-native";

const family = Platform.select({
  ios:     "System",
  android: "sans-serif",
  default: "System",
});

const familySemibold = Platform.select({
  ios:     "System",
  android: "sans-serif-medium",
  default: "System",
});

export const typography: Record<string, TextStyle> = {
  display: {
    fontFamily: familySemibold,
    fontSize:    32,
    fontWeight:  "700",
    lineHeight:  38,
    letterSpacing: -0.5,
  },
  h1: {
    fontFamily: familySemibold,
    fontSize:    24,
    fontWeight:  "700",
    lineHeight:  30,
  },
  h2: {
    fontFamily: familySemibold,
    fontSize:    18,
    fontWeight:  "600",
    lineHeight:  24,
  },
  body: {
    fontFamily: family,
    fontSize:    15,
    fontWeight:  "400",
    lineHeight:  22,
  },
  bodyEmphasised: {
    fontFamily: familySemibold,
    fontSize:    15,
    fontWeight:  "600",
    lineHeight:  22,
  },
  caption: {
    fontFamily: family,
    fontSize:    13,
    fontWeight:  "400",
    lineHeight:  18,
  },
  mono: {
    fontFamily: Platform.select({ ios: "Menlo", android: "monospace", default: "monospace" }),
    fontSize:    14,
    fontVariant: ["tabular-nums"],
  },
};
