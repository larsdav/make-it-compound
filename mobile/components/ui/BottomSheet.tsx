import { useCallback, useEffect, type ReactNode } from "react";
import { Keyboard, Modal, Platform, Pressable, View, StyleSheet } from "react-native";
import { Gesture, GestureDetector, GestureHandlerRootView } from "react-native-gesture-handler";
import Animated, {
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { colors } from "../../constants/colors";
import { SHEET_MAX_WIDTH } from "../../constants/layout";
import { useBreakpoint } from "../../hooks/useBreakpoint";
import { bottomSheetSnaps, nearestSnapTarget, visibleSheetHeight } from "./bottomSheetGeometry";
import { ToastOutlet } from "./Toast";

export interface BottomSheetProps {
  isOpen: boolean;
  onClose: () => void;
  children: ReactNode;
  /** Fractions of screen height, ascending. Default [0.5, 0.9]. */
  snapPoints?: [number, number];
}

/**
 * Draggable bottom sheet (reanimated + gesture-handler): grab handle,
 * backdrop dismissal, snaps at 50% / 90% of screen height by default.
 * Drag up past the first snap to expand; drag down past it to dismiss.
 */
export function BottomSheet({ isOpen, onClose, children, snapPoints = [0.5, 0.9] }: BottomSheetProps) {
  const { width: windowWidth, height: screenHeight } = useBreakpoint();
  const insets = useSafeAreaInsets();

  // On wide screens the sheet is capped and FLOATS centered above the bottom
  // edge (all four corners rounded) instead of spanning edge-to-edge. On
  // phones sheetWidth === windowWidth and nothing changes.
  const sheetWidth = Math.min(windowWidth, SHEET_MAX_WIDTH);
  const floating = sheetWidth < windowWidth;
  const floatGap = floating ? 12 + insets.bottom : 0;

  // translateY is measured from the OPEN (tallest) position; the body is
  // `fullHeight` tall and sits offscreen by that amount when closed (plus the
  // float gap, or a floating sheet's top would peek above the screen edge).
  const { fullHeight, halfY, closedY, snapTargets } = bottomSheetSnaps(
    screenHeight,
    snapPoints,
    floatGap,
  );

  const translateY = useSharedValue(closedY);
  const dragStartY = useSharedValue(0);
  // Height the keyboard currently covers; shrinks the content region so inputs
  // (and any inner ScrollView/FlashList viewport) stay above the keyboard
  // instead of being hidden behind it. The sheet is absolutely positioned, so
  // KeyboardAvoidingView can't help here — we track it ourselves.
  const keyboardHeight = useSharedValue(0);

  useEffect(() => {
    translateY.value = withTiming(isOpen ? halfY : closedY, { duration: 250 });
  }, [isOpen, halfY, closedY, translateY]);

  useEffect(() => {
    // iOS fires will* before the animation (smoother); Android only has did*.
    const showEvt = Platform.OS === "ios" ? "keyboardWillShow" : "keyboardDidShow";
    const hideEvt = Platform.OS === "ios" ? "keyboardWillHide" : "keyboardDidHide";
    const show = Keyboard.addListener(showEvt, (e) => {
      keyboardHeight.value = withTiming(e.endCoordinates.height, { duration: 200 });
      // Expand to the fully-open snap so the shrunk content region still has
      // room — a half-height sheet minus the keyboard leaves almost nothing.
      translateY.value = withTiming(0, { duration: 200 });
    });
    const hide = Keyboard.addListener(hideEvt, () => {
      keyboardHeight.value = withTiming(0, { duration: 200 });
    });
    return () => {
      show.remove();
      hide.remove();
    };
  }, [keyboardHeight, translateY]);

  const close = useCallback(() => onClose(), [onClose]);

  const pan = Gesture.Pan()
    .onStart(() => {
      dragStartY.value = translateY.value;
    })
    .onUpdate((event) => {
      const next = dragStartY.value + event.translationY;
      translateY.value = Math.max(0, next);
    })
    .onEnd((event) => {
      const projected = translateY.value + event.velocityY * 0.1;
      // Snap to the nearest of: fully open (0), half (halfY), closed.
      const target = nearestSnapTarget(projected, snapTargets);
      translateY.value = withTiming(target, { duration: 200 });
      if (target === closedY) runOnJS(close)();
    });

  const sheetStyle = useAnimatedStyle(() => ({
    transform: [{ translateY: translateY.value }],
  }));

  // The body is `fullHeight` tall and slides; the bottom `translateY` worth of
  // it sits offscreen. Size the content region to the VISIBLE window so flex-1
  // children (FlashList/ScrollView) are bounded to what's on screen and their
  // tail never falls below the fold (the "cutoff" bug).
  const contentStyle = useAnimatedStyle(() => ({
    height: Math.max(0, visibleSheetHeight(translateY.value, fullHeight) - keyboardHeight.value),
  }));

  const backdropStyle = useAnimatedStyle(() => ({
    opacity: 1 - translateY.value / closedY,
  }));

  if (!isOpen) return null;

  // Render in a Modal so the sheet always escapes to the window root and covers
  // the full screen, no matter where the trigger is mounted in the tree —
  // mounting a BottomSheet inside a ScrollView would otherwise position its
  // absolute-fill against the scroll content frame, leaving later siblings
  // painting on top of it (the transaction-detail "jumbled sheet" bug).
  // Modal content lives in a separate native hierarchy outside the app's root
  // GestureHandlerRootView, so it gets its own here or the grab-handle pan
  // gesture is dead on Android.
  return (
    <Modal
      visible={isOpen}
      transparent
      statusBarTranslucent
      animationType="none"
      onRequestClose={close}
    >
      <GestureHandlerRootView style={StyleSheet.absoluteFill}>
        <View style={StyleSheet.absoluteFill} pointerEvents="box-none">
          <Animated.View style={[StyleSheet.absoluteFill, backdropStyle, { backgroundColor: colors.backdrop }]}>
            <Pressable accessibilityLabel="Close" style={StyleSheet.absoluteFill} onPress={close} />
          </Animated.View>
          <Animated.View
            style={[
              sheetStyle,
              {
                position: "absolute",
                left: (windowWidth - sheetWidth) / 2,
                width: sheetWidth,
                bottom: floatGap,
                height: fullHeight,
                borderTopLeftRadius: 20,
                borderTopRightRadius: 20,
                borderBottomLeftRadius: floating ? 20 : 0,
                borderBottomRightRadius: floating ? 20 : 0,
                backgroundColor: colors.surface,
                overflow: "hidden",
              },
            ]}
          >
            <Animated.View style={contentStyle}>
              {/* Only the grab handle is draggable — wrapping the whole sheet in
                  the Pan gesture lets it steal vertical drags from inner
                  ScrollView/FlashList content, which can't then scroll (the
                  documented gesture-vs-scroll issue). Backdrop tap still dismisses. */}
              <GestureDetector gesture={pan}>
                <View className="items-center py-3" hitSlop={12}>
                  <View className="h-1.5 w-10 rounded-full bg-border" />
                </View>
              </GestureDetector>
              {/* A floating sheet already clears the bottom safe area via its
                  float gap — pad for aesthetics only, not the inset. */}
              <View style={{ flex: 1, paddingBottom: floating ? 12 : insets.bottom }}>
                {children}
              </View>
            </Animated.View>
          </Animated.View>
          {/* Toasts shown while this sheet is open render here, INSIDE the
              modal window, so they're visible on top of the sheet instead of
              hidden behind it at the app root. */}
          <ToastOutlet />
        </View>
      </GestureHandlerRootView>
    </Modal>
  );
}
