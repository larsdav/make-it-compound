/**
 * Compound brand mark — the stylized cream "C" arc with a gold growth arrow,
 * matching the app icon (assets/icon.svg) exactly. Rendered as SVG so it
 * stays crisp at any size and can sit inline in the UI (sign-in, splashes,
 * empty states) instead of shipping a raster.
 *
 * Coordinates are lifted straight from assets/icon.svg (1024×1024 viewBox).
 */

import Svg, { Path, Polygon, Rect } from "react-native-svg";
import { colors } from "@/theme/colors";

interface Props {
  size?: number;
  /** Draw the green rounded-square background (the full app-icon look). */
  background?: boolean;
}

export function BrandMark({ size = 64, background = true }: Props) {
  return (
    <Svg width={size} height={size} viewBox="0 0 1024 1024" accessibilityLabel="Compound">
      {background ? (
        <Rect x={0} y={0} width={1024} height={1024} rx={232} fill={colors.brand.green} />
      ) : null}
      {/* C arc */}
      <Path
        d="M 720 320 a 240 240 0 1 0 0 384"
        stroke={colors.brand.cream}
        strokeWidth={80}
        strokeLinecap="round"
        fill="none"
      />
      {/* Growth arrow */}
      <Path
        d="M 380 620 L 470 530 L 540 600 L 700 440"
        stroke={colors.brand.gold}
        strokeWidth={40}
        strokeLinecap="round"
        strokeLinejoin="round"
        fill="none"
      />
      <Polygon points="660,420 700,440 680,480" fill={colors.brand.gold} />
    </Svg>
  );
}
