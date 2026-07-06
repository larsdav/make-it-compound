import type { ReactNode } from "react";
import {
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  View,
  type StyleProp,
  type ViewStyle,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { CONTENT_MAX_WIDTH } from "../../constants/layout";
import { useColors, useTheme } from "../../contexts/ThemeContext";

export interface ScreenProps {
  children: ReactNode;
  style?: StyleProp<ViewStyle>;
  scrollable?: boolean;
  keyboardAware?: boolean;
  /** Skip the top inset when the screen renders its own header. */
  edgeTop?: boolean;
  /** Escape hatch: skip the wide-screen content-width cap. */
  fullWidth?: boolean;
}

/** Centered content column: full width on phones, capped on wide screens so
 *  single-column layouts don't stretch edge-to-edge on tablets/foldables. */
const contentColumnStyle: ViewStyle = {
  width: "100%",
  maxWidth: CONTENT_MAX_WIDTH,
  alignSelf: "center",
};

/** Standard screen wrapper: brand background, safe-area, optional scroll +
 *  keyboard avoidance. Every screen renders inside one of these. */
export function Screen({
  children,
  style,
  scrollable = false,
  keyboardAware = false,
  edgeTop = true,
  fullWidth = false,
}: ScreenProps) {
  const insets = useSafeAreaInsets();
  // Consuming the theme guarantees Screen re-renders on a light↔dark flip.
  // Keying the root View on `resolved` (below) then remounts the screen body,
  // so inline `style={{ ...colors.x }}` reads throughout the tree re-evaluate
  // against the new theme — NativeWind className tokens flip via vars() on
  // their own, but inline color reads need this remount because the screen
  // subtree otherwise bails out of re-rendering (stable `children` prop).
  const { resolved } = useTheme();
  const colors = useColors();

  const inner = scrollable ? (
    // The ScrollView stays full-bleed (gutter drags still scroll on wide
    // screens); only its CONTENT container is capped and centered.
    <ScrollView
      className="flex-1"
      contentContainerStyle={[{ flexGrow: 1 }, fullWidth ? null : contentColumnStyle]}
      keyboardShouldPersistTaps="handled"
    >
      {children}
    </ScrollView>
  ) : fullWidth ? (
    children
  ) : (
    <View style={[{ flex: 1 }, contentColumnStyle]}>{children}</View>
  );

  const body = keyboardAware ? (
    <KeyboardAvoidingView
      className="flex-1"
      behavior={Platform.OS === "ios" ? "padding" : "height"}
    >
      {inner}
    </KeyboardAvoidingView>
  ) : (
    inner
  );

  return (
    <View
      key={resolved}
      className="flex-1"
      style={[
        {
          backgroundColor: colors.background,
          paddingTop: edgeTop ? insets.top : 0,
          // Landscape display-cutout/rounded-corner insets — 0 in portrait.
          paddingLeft: insets.left,
          paddingRight: insets.right,
        },
        style,
      ]}
    >
      {body}
    </View>
  );
}
