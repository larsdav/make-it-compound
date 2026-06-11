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

  const heights = [snapPoints[0] * screenHeight, snapPoints[1] * screenHeight] as const;
  // translateY measured from the OPEN (tallest) position; sheet is
  // heights[1] tall and sits offscreen by that amount when closed.
  const closedY = heights[1];
  const halfY = heights[1] - heights[0];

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
      // Choose the nearest of: fully open (0), half (halfY), closed.
      const targets = [0, halfY, closedY];
      let target = targets[0] as number;
      for (const t of targets) {
        if (Math.abs(projected - t) < Math.abs(projected - target)) target = t;
      }
      translateY.value = withTiming(target, { duration: 200 });
      if (target === closedY) runOnJS(close)();
    });

  const sheetStyle = useAnimatedStyle(() => ({
    transform: [{ translateY: translateY.value }],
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
      <GestureDetector gesture={pan}>
        <Animated.View
          style={[
            sheetStyle,
            {
              position: "absolute",
              left: 0,
              right: 0,
              bottom: 0,
              height: heights[1],
              borderTopLeftRadius: 20,
              borderTopRightRadius: 20,
              backgroundColor: colors.surface,
              paddingBottom: insets.bottom,
            },
          ]}
        >
          <View className="items-center py-3">
            <View className="h-1.5 w-10 rounded-full bg-border" />
          </View>
          {children}
        </Animated.View>
      </GestureDetector>
    </View>
  );
}
