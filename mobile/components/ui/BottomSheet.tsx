import { useCallback, useEffect, type ReactNode } from "react";
import { Pressable, useWindowDimensions, View, StyleSheet } from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import Animated, {
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { colors } from "../../constants/colors";
import { bottomSheetSnaps, nearestSnapTarget, visibleSheetHeight } from "./bottomSheetGeometry";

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
  const { height: screenHeight } = useWindowDimensions();
  const insets = useSafeAreaInsets();

  // translateY is measured from the OPEN (tallest) position; the body is
  // `fullHeight` tall and sits offscreen by that amount when closed.
  const { fullHeight, halfY, closedY, snapTargets } = bottomSheetSnaps(screenHeight, snapPoints);

  const translateY = useSharedValue(closedY);
  const dragStartY = useSharedValue(0);

  useEffect(() => {
    translateY.value = withTiming(isOpen ? halfY : closedY, { duration: 250 });
  }, [isOpen, halfY, closedY, translateY]);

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
    height: visibleSheetHeight(translateY.value, fullHeight),
  }));

  const backdropStyle = useAnimatedStyle(() => ({
    opacity: 1 - translateY.value / closedY,
  }));

  if (!isOpen) return null;

  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="box-none">
      <Animated.View style={[StyleSheet.absoluteFill, backdropStyle, { backgroundColor: colors.backdrop }]}>
        <Pressable accessibilityLabel="Close" style={StyleSheet.absoluteFill} onPress={close} />
      </Animated.View>
      <Animated.View
        style={[
          sheetStyle,
          {
            position: "absolute",
            left: 0,
            right: 0,
            bottom: 0,
            height: fullHeight,
            borderTopLeftRadius: 20,
            borderTopRightRadius: 20,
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
          <View style={{ flex: 1, paddingBottom: insets.bottom }}>{children}</View>
        </Animated.View>
      </Animated.View>
    </View>
  );
}
