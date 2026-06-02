/**
 * Layout + elevation tokens. Centralised so spacing, corner radius, and
 * shadows stay consistent the way the web's Tailwind scale does. The shadow
 * values approximate Tailwind's `shadow-sm` / `shadow-md` / `shadow-lg`
 * (warm, low-opacity) so cards read as gently lifted off the cream
 * background instead of flat hairline boxes.
 */

import { Platform, type ViewStyle } from "react-native";

export const radius = {
  sm:   8,
  md:   12,
  lg:   16,
  xl:   20,
  pill: 999,
} as const;

export const spacing = {
  xs:  4,
  sm:  8,
  md:  12,
  lg:  16,
  xl:  24,
  xxl: 32,
} as const;

/**
 * Cross-platform elevation. iOS reads the shadow* props; Android only honors
 * `elevation` (which forces a grey shadow) so we pair them. Keep opacities low
 * — on the cream surface a heavy shadow looks muddy.
 */
function shadow(elevation: number, radius: number, opacity: number, y: number): ViewStyle {
  return Platform.select<ViewStyle>({
    ios: {
      shadowColor:   "#1A1A18",
      shadowOpacity: opacity,
      shadowRadius:  radius,
      shadowOffset:  { width: 0, height: y },
    },
    android: { elevation },
    default: {},
  })!;
}

export const shadows = {
  /** Resting cards — barely-there lift. */
  sm: shadow(2, 8,  0.05, 2),
  /** Hero / stat strip — a touch more presence. */
  md: shadow(4, 14, 0.07, 4),
  /** Floating bars, sheets, FABs. */
  lg: shadow(8, 22, 0.12, 8),
} as const;
