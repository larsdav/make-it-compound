import { Redirect, Stack } from "expo-router";
import { useSession } from "../../hooks/useSession";

export default function OnboardingLayout() {
  const { session, isInitialized } = useSession();

  if (!isInitialized) return null;
  if (!session) return <Redirect href="/(auth)" />;

  return <Stack screenOptions={{ headerShown: false, gestureEnabled: false }} />;
}
