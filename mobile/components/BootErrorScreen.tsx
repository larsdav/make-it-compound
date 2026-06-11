import { Text, View } from "react-native";
import { Screen } from "./layout/Screen";
import { Button } from "./ui/Button";
import { useAuthStore } from "../stores/auth";
import { useNetwork } from "../hooks/useNetwork";

/**
 * Shown when the launch snapshot (GET /api/mobile/boot) has NEVER loaded and
 * the last attempt failed — almost always "offline at cold start". Without
 * this the layouts fell through to render the tab navigator with an empty
 * gate, which both leaked past the subscription wall and bottomed out in a
 * blank/black screen when the child screens' own queries also failed.
 *
 * A "Try again" button (rather than relying on the user to swipe) and a
 * sign-out escape hatch so a wedged session is never a dead end.
 */
export function BootErrorScreen({ onRetry }: { onRetry: () => void }) {
  const { isOffline } = useNetwork();
  const signOut = useAuthStore((s) => s.signOut);

  return (
    <Screen>
      <View className="flex-1 items-center justify-center px-8">
        <Text className="text-5xl">{isOffline ? "📡" : "⚠️"}</Text>
        <Text className="mt-4 text-center font-sans text-xl font-bold text-foreground">
          {isOffline ? "You're offline" : "Can't reach Compound"}
        </Text>
        <Text className="mt-2 text-center font-sans text-sm text-muted-foreground">
          {isOffline
            ? "Compound needs a connection to load your finances. Reconnect and try again."
            : "We couldn't load your account. Check your connection and try again."}
        </Text>
        <View className="mt-6 w-full gap-3">
          <Button onPress={onRetry}>Try again</Button>
          <Button variant="ghost" onPress={() => void signOut()}>
            Sign out
          </Button>
        </View>
      </View>
    </Screen>
  );
}
