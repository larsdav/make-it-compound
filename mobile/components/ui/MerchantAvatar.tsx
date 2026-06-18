import { useState } from "react";
import { Text, View } from "react-native";
import { Image } from "expo-image";
import { colors } from "../../constants/colors";

interface Props {
  /** Plaid-enriched merchant logo URL (wire `transaction.logoUrl`). */
  logoUrl: string | null | undefined;
  /** Category emoji glyph — the fallback when there's no usable logo. */
  icon: string | null | undefined;
  /** Category hex color — tints the fallback glyph circle. */
  color?: string | null;
  /** Square size in points. Defaults to 40 (transaction rows). */
  size?: number;
}

/**
 * Avatar for a transaction or recurring bill — the mobile mirror of web's
 * `components/app/MerchantAvatar`. Renders the Plaid-enriched merchant logo
 * when available; on load failure (expired Plaid CDN URL, offline) silently
 * falls back to the category emoji on a tinted circle (the same UI the row
 * rendered before logos landed).
 */
export function MerchantAvatar({ logoUrl, icon, color, size = 40 }: Props) {
  const [broken, setBroken] = useState(false);

  // Defensive: the retired domain-guess path stamped clearbit URLs into
  // merchant logo fields. Let them fall through to the glyph (web does the
  // same — those hosts aren't a real logo CDN).
  const usable = logoUrl && !/(^|\.)clearbit\.com\//i.test(logoUrl);

  if (!usable || broken) {
    const glyphBg = color ? `${color}18` : colors.muted; // "18" ≈ 9% alpha
    return (
      <View
        className="items-center justify-center rounded-full"
        style={{ width: size, height: size, backgroundColor: glyphBg }}
      >
        <Text style={{ fontSize: size * 0.45 }}>{icon ?? "💳"}</Text>
      </View>
    );
  }

  return (
    <View
      className="items-center justify-center overflow-hidden rounded-full"
      style={{
        width: size,
        height: size,
        backgroundColor: colors.surface,
        borderWidth: 1,
        borderColor: colors.border,
      }}
    >
      <Image
        source={{ uri: logoUrl! }}
        style={{ width: size, height: size }}
        contentFit="contain"
        transition={120}
        onError={() => setBroken(true)}
        accessibilityIgnoresInvertColors
      />
    </View>
  );
}
