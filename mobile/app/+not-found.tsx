import { Link } from "expo-router";
import { Text, View } from "react-native";
import { Screen } from "../components/layout/Screen";

export default function NotFoundScreen() {
  return (
    <Screen>
      <View className="flex-1 items-center justify-center px-8">
        <Text className="mb-2 font-sans text-lg font-semibold text-foreground">
          This screen doesn&apos;t exist
        </Text>
        <Link href="/" className="font-sans text-base text-primary">
          Go home
        </Link>
      </View>
    </Screen>
  );
}
