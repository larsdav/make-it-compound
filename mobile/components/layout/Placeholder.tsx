import { Text, View } from "react-native";
import { Screen } from "./Screen";

/** Session-1 placeholder body — every unbuilt route renders one of these so
 *  navigation is complete before Sessions 2/3 fill the screens in. */
export function Placeholder({ title, session = 2 }: { title: string; session?: 2 | 3 }) {
  return (
    <Screen>
      <View className="flex-1 items-center justify-center px-8">
        <Text className="font-sans text-lg font-semibold text-foreground">{title}</Text>
        <Text className="mt-1 font-sans text-sm text-muted-foreground">
          Built in Session {session}
        </Text>
      </View>
    </Screen>
  );
}
