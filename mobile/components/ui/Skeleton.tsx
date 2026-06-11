import { useEffect } from "react";
import type { DimensionValue } from "react-native";
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withRepeat,
  withTiming,
} from "react-native-reanimated";
import { colors } from "../../constants/colors";

export interface SkeletonProps {
  width?: DimensionValue;
  height?: DimensionValue;
  borderRadius?: number;
  /** Stagger offset in ms — list rows pulse sequentially (80ms per row). */
  delay?: number;
}

/**
 * Single shimmer block — the atomic unit every skeleton composes.
 *
 * Opacity pulse runs on the UI thread (Reanimated), 900ms per half-cycle
 * (1.8s full cycle, matching the web's animate-pulse override). Color is the
 * theme-dynamic `colors.muted` token — in dark mode that's ink-700 #1F2C27,
 * which sits lighter than the card surface so shimmer stays visible on cards.
 *
 * Screen-level skeletons live in components/skeletons/screens/ and shared
 * row/card skeletons in components/skeletons/ — compose those rather than
 * drawing bespoke shapes in a screen file.
 */
export function Skeleton({ width = "100%", height = 16, borderRadius = 8, delay = 0 }: SkeletonProps) {
  const opacity = useSharedValue(1);

  useEffect(() => {
    opacity.value = withDelay(
      delay,
      withRepeat(withTiming(0.4, { duration: 900 }), -1, true),
    );
  }, [opacity, delay]);

  const style = useAnimatedStyle(() => ({ opacity: opacity.value }));

  return (
    <Animated.View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[style, { width, height, borderRadius, backgroundColor: colors.muted }]}
    />
  );
}

/* Convenience wrappers — match the web primitive names (components/ui/skeleton.tsx). */

export function SkeletonText({
  width = "80%",
  delay,
}: {
  width?: DimensionValue;
  delay?: number;
}) {
  return <Skeleton width={width} height={16} borderRadius={4} delay={delay} />;
}

export function SkeletonHeading({
  width = "60%",
  delay,
}: {
  width?: DimensionValue;
  delay?: number;
}) {
  return <Skeleton width={width} height={28} borderRadius={4} delay={delay} />;
}

export function SkeletonAmount({ width = 160, delay }: { width?: number; delay?: number }) {
  return <Skeleton width={width} height={40} borderRadius={4} delay={delay} />;
}

export function SkeletonAvatar({ size = 40, delay }: { size?: number; delay?: number }) {
  return <Skeleton width={size} height={size} borderRadius={size / 2} delay={delay} />;
}

export function SkeletonProgressBar({
  width = "100%",
  delay,
}: {
  width?: DimensionValue;
  delay?: number;
}) {
  return <Skeleton width={width} height={8} borderRadius={4} delay={delay} />;
}

export function SkeletonBadge({ delay }: { delay?: number }) {
  return <Skeleton width={64} height={20} borderRadius={10} delay={delay} />;
}
