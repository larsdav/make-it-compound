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
import { colors } from "../../constants/colors";

export interface ScreenProps {
  children: ReactNode;
  style?: StyleProp<ViewStyle>;
  scrollable?: boolean;
  keyboardAware?: boolean;
  /** Skip the top inset when the screen renders its own header. */
  edgeTop?: boolean;
}

/** Standard screen wrapper: brand background, safe-area, optional scroll +
 *  keyboard avoidance. Every screen renders inside one of these. */
export function Screen({
  children,
  style,
  scrollable = false,
  keyboardAware = false,
  edgeTop = true,
}: ScreenProps) {
  const insets = useSafeAreaInsets();

  const inner = scrollable ? (
    <ScrollView
      className="flex-1"
      contentContainerStyle={{ flexGrow: 1 }}
      keyboardShouldPersistTaps="handled"
    >
      {children}
    </ScrollView>
  ) : (
    children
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
      className="flex-1"
      style={[
        {
          backgroundColor: colors.background,
          paddingTop: edgeTop ? insets.top : 0,
        },
        style,
      ]}
    >
      {body}
    </View>
  );
}
