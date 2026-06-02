/**
 * Merchant logo with graceful fallback. Mirrors the web's <MerchantAvatar />.
 *
 * - `expo-image` for fast, disk-cached image loading (vs. RN's default
 *   `<Image>` which has no memory or disk cache by default and decodes
 *   from network on every render).
 * - Falls back to a colored initials chip when:
 *     • logoUrl is null (no Plaid logo + no Clearbit guess)
 *     • the image errors (404, network, malformed)
 * - Hashes the merchant name to a stable colour so the same merchant
 *   gets the same chip across sessions.
 */

import { useState } from "react";
import { StyleSheet, Text, View, type ViewStyle } from "react-native";
import { Image } from "expo-image";
import { colors } from "@/theme/colors";

interface Props {
  logoUrl: string | null | undefined;
  name:    string | null | undefined;
  size?:   number;
  style?:  ViewStyle;
}

const PALETTE = [
  "#0B7C66", "#1F6FEB", "#A23B72", "#E76F51", "#7B68EE",
  "#2E8B57", "#D97706", "#4F46E5", "#DC2626", "#0891B2",
];

function colorFor(name: string): string {
  let h = 0;
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) | 0;
  return PALETTE[Math.abs(h) % PALETTE.length]!;
}

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0]!.slice(0, 2).toUpperCase();
  return (parts[0]![0]! + parts[1]![0]!).toUpperCase();
}

export function MerchantAvatar({ logoUrl, name, size = 36, style }: Props) {
  const [errored, setErrored] = useState(false);
  const showLogo = logoUrl && !errored;
  // Guard against a null/empty name (e.g. a transaction with neither a
  // merchant nor a name) so colorFor()/initials() never read `.length` of
  // undefined.
  const safeName = (name ?? "").trim() || "?";

  const containerStyle: ViewStyle = {
    width: size, height: size, borderRadius: size / 2,
    alignItems: "center", justifyContent: "center",
    overflow: "hidden",
    backgroundColor: showLogo ? colors.surface.divider : colorFor(safeName),
  };

  if (showLogo) {
    return (
      <View style={[containerStyle, style]} accessibilityElementsHidden importantForAccessibility="no">
        <Image
          source={logoUrl}
          style={{ width: size, height: size }}
          contentFit="cover"
          transition={120}
          cachePolicy="memory-disk"
          onError={() => setErrored(true)}
        />
      </View>
    );
  }

  return (
    <View style={[containerStyle, style]} accessibilityElementsHidden importantForAccessibility="no">
      <Text style={[styles.initials, { fontSize: size * 0.4 }]}>{initials(safeName)}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  initials: { color: "#fff", fontWeight: "700" },
});
