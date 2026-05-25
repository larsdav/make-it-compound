/**
 * Skeleton loading placeholders — animated pulse that matches the
 * eventual content layout instead of a generic spinner. Mobile users
 * read these as "content is coming" much more reliably than a wheel.
 *
 *   <SkeletonBlock height={20} width="60%" />
 *   <SkeletonRow height={44} />
 *   <SkeletonList rows={6} />
 */

import { useEffect, useState } from "react";
import { Animated, Easing, StyleSheet, View, type DimensionValue, type ViewStyle } from "react-native";
import { colors } from "@/theme/colors";

function usePulse() {
  // Lazy init — Animated.Value must only be constructed once per mount.
  const [opacity] = useState(() => new Animated.Value(0.5));
  useEffect(() => {
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(opacity, { toValue: 1,   duration: 700, easing: Easing.inOut(Easing.ease), useNativeDriver: true }),
        Animated.timing(opacity, { toValue: 0.5, duration: 700, easing: Easing.inOut(Easing.ease), useNativeDriver: true }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [opacity]);
  return opacity;
}

interface BlockProps {
  width?:  DimensionValue;
  height?: number;
  style?:  ViewStyle;
  radius?: number;
}

export function SkeletonBlock({ width = "100%", height = 14, style, radius = 6 }: BlockProps) {
  const opacity = usePulse();
  return (
    <Animated.View
      testID="skeleton-block"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[
        { width, height, borderRadius: radius, backgroundColor: colors.surface.divider, opacity },
        style,
      ]}
    />
  );
}

/** Row that mimics a list item: title line + subtitle line + right-side block. */
export function SkeletonRow() {
  return (
    <View style={styles.row}>
      <View style={{ flex: 1, gap: 8 }}>
        <SkeletonBlock width="55%" height={14} />
        <SkeletonBlock width="35%" height={11} />
      </View>
      <SkeletonBlock width={70} height={16} />
    </View>
  );
}

interface ListProps {
  /** How many rows of skeleton to render. */
  rows?:  number;
  /** Wrap the rows in a card-like container (matches our real lists). */
  card?:  boolean;
}

export function SkeletonList({ rows = 6, card = true }: ListProps) {
  const content = (
    <View>
      {Array.from({ length: rows }).map((_, i) => (
        <View key={i} style={[i > 0 && styles.divider]}>
          <SkeletonRow />
        </View>
      ))}
    </View>
  );
  if (!card) return content;
  return <View style={styles.card}>{content}</View>;
}

/** Block sized like a stat card (used on dashboard). */
export function SkeletonCard({ lines = 2 }: { lines?: number }) {
  return (
    <View style={styles.statCard}>
      <SkeletonBlock width="40%" height={10} />
      <View style={{ height: 8 }} />
      {Array.from({ length: lines }).map((_, i) => (
        <View key={i} style={{ marginTop: i === 0 ? 8 : 6 }}>
          <SkeletonBlock width={i === 0 ? "70%" : "50%"} height={i === 0 ? 22 : 12} />
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  row:     { paddingHorizontal: 16, paddingVertical: 14, flexDirection: "row", alignItems: "center", gap: 12 },
  divider: { borderTopWidth: 1, borderTopColor: colors.surface.divider },
  card:    {
    backgroundColor: colors.surface.card,
    borderRadius: 16, borderWidth: 1, borderColor: colors.surface.border, overflow: "hidden",
  },
  statCard:{
    padding: 16,
    backgroundColor: colors.surface.card,
    borderRadius: 16, borderWidth: 1, borderColor: colors.surface.border,
  },
});
