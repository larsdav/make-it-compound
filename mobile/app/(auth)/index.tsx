import { Image, Pressable, Text, View } from "react-native";
import { useRouter } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Button } from "../../components/ui";
import { colors } from "../../constants/colors";
import { copy } from "../../constants/copy";
import { CONTENT_MAX_WIDTH } from "../../constants/layout";
import { MIN_TOUCH_TARGET } from "../../constants/spacing";

export default function WelcomeScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();

  return (
    <View className="flex-1" style={{ backgroundColor: colors.primary }}>
      <View className="flex-1 items-center" style={{ paddingTop: insets.top }}>
        <View style={{ flex: 0.4 }} />
        <Image
          source={require("../../assets/icon.png")}
          style={{ width: 96, height: 96, borderRadius: 24 }}
          accessibilityLabel="Compound"
        />
        <Text className="mt-8 px-8 text-center font-sans text-4xl font-bold text-white">
          {copy.tagline}
        </Text>
        {/* Brand cream at ~67% alpha for the on-green subtitle. */}
        <Text className="mt-3 px-8 text-center font-sans text-lg" style={{ color: `${colors.cream}AA` }}>
          With a coach in your corner.
        </Text>
        <View style={{ flex: 0.6 }} />
      </View>
      {/* Renders outside <Screen>, so it caps its own width on wide screens. */}
      <View
        className="w-full gap-3 self-center px-6"
        style={{ maxWidth: CONTENT_MAX_WIDTH, paddingBottom: insets.bottom + 24 }}
      >
        <Button
          variant="primary"
          size="lg"
          style={{ backgroundColor: colors.accent }}
          onPress={() => router.push("/(auth)/login")}
        >
          Get started
        </Button>
        <Pressable
          accessibilityRole="button"
          className="items-center justify-center"
          style={{ minHeight: MIN_TOUCH_TARGET }}
          onPress={() => router.push("/(auth)/login")}
        >
          <Text className="font-sans text-base font-medium text-white">
            I already have an account
          </Text>
        </Pressable>
      </View>
    </View>
  );
}
