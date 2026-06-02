/**
 * Inter font — bundled for exact parity with the web (which loads Inter via
 * next/font). Loaded once at startup in app/_layout.tsx via useFonts; the
 * splash screen is held until the map resolves so no text ever flashes in
 * the system font first.
 *
 * Only the four weights the type scale actually uses are bundled (regular /
 * medium / semibold / bold) to keep the asset payload small. Reference these
 * family-name constants everywhere instead of `fontWeight` — on Android,
 * fontWeight does NOT switch between separately-registered font files, so a
 * "600" on a Regular family renders as regular. Picking the right family is
 * the only reliable cross-platform way to get the intended weight.
 */

import {
  Inter_400Regular,
  Inter_500Medium,
  Inter_600SemiBold,
  Inter_700Bold,
} from "@expo-google-fonts/inter";

export const interFontMap = {
  Inter_400Regular,
  Inter_500Medium,
  Inter_600SemiBold,
  Inter_700Bold,
} as const;

export const fontFamily = {
  regular:  "Inter_400Regular",
  medium:   "Inter_500Medium",
  semibold: "Inter_600SemiBold",
  bold:     "Inter_700Bold",
} as const;
