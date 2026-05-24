/**
 * Modal bottom sheet — used by categorize / cover-from / contribute /
 * filter screens. Uses RN's Modal for a single-import primitive
 * instead of adding @gorhom/bottom-sheet just for v1.
 */

import { useEffect, useState } from "react";
import {
  Animated, Dimensions, Easing, KeyboardAvoidingView, Modal, Platform, Pressable,
  StyleSheet, View, useWindowDimensions,
} from "react-native";
import { colors } from "@/theme/colors";

interface Props {
  visible:    boolean;
  onClose:    () => void;
  children:   React.ReactNode;
  testID?:    string;
}

export function Sheet({ visible, onClose, children, testID }: Props) {
  const { height } = useWindowDimensions();
  // Lazy init — `new Animated.Value(...)` must only run once per mount.
  // Seed with the current screen height (sync via Dimensions) so the sheet
  // starts off-screen below; the effect below animates to 0 when visible.
  const [offset] = useState(() => new Animated.Value(Dimensions.get("window").height));

  useEffect(() => {
    Animated.timing(offset, {
      toValue:  visible ? 0 : height,
      duration: visible ? 220 : 180,
      easing:   Easing.out(Easing.cubic),
      useNativeDriver: true,
    }).start();
  }, [visible, offset, height]);

  return (
    <Modal
      transparent
      visible={visible}
      animationType="none"
      onRequestClose={onClose}
      testID={testID}
    >
      <Pressable style={styles.backdrop} onPress={onClose} accessibilityLabel="Dismiss sheet" />
      <KeyboardAvoidingView
        behavior={Platform.OS === "ios" ? "padding" : undefined}
        style={styles.kbWrap}
        pointerEvents="box-none"
      >
        <Animated.View style={[styles.sheet, { transform: [{ translateY: offset }] }]}>
          <View style={styles.handle} />
          {children}
        </Animated.View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    position: "absolute", top: 0, left: 0, right: 0, bottom: 0,
    backgroundColor: "rgba(0,0,0,0.4)",
  },
  kbWrap: { flex: 1, justifyContent: "flex-end" },
  sheet: {
    backgroundColor: colors.surface.card,
    borderTopLeftRadius:  20,
    borderTopRightRadius: 20,
    padding: 16,
    paddingBottom: 32,
    maxHeight: "85%",
  },
  handle: {
    alignSelf: "center", width: 36, height: 4, borderRadius: 999,
    backgroundColor: colors.surface.divider, marginBottom: 12,
  },
});
