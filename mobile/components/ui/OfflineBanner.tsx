import { Text } from "react-native";
import Animated, { SlideInUp, SlideOutUp } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useNetwork } from "../../hooks/useNetwork";
import { colors } from "../../constants/colors";

/** Slides down from the top while the device is offline. Mount once at root. */
export function OfflineBanner() {
  const { isOffline } = useNetwork();
  const insets = useSafeAreaInsets();

  if (!isOffline) return null;

  return (
    <Animated.View
      entering={SlideInUp.duration(250)}
      exiting={SlideOutUp.duration(200)}
      style={{
        position: "absolute",
        top: 0,
        left: 0,
        right: 0,
        zIndex: 50,
        paddingTop: insets.top,
        backgroundColor: colors.foreground,
      }}
    >
      <Text className="px-4 py-2 text-center font-sans text-xs font-medium text-white">
        You&apos;re offline — showing cached data
      </Text>
    </Animated.View>
  );
}
