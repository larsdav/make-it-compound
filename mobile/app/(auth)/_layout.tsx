import { Redirect, Stack } from "expo-router";
import { useSession } from "../../hooks/useSession";

export default function AuthLayout() {
  const { session, isInitialized } = useSession();

  if (!isInitialized) return null; // splash screen still up
  // Already signed in → straight to the app.
  if (session) return <Redirect href="/(app)" />;

  return <Stack screenOptions={{ headerShown: false }} />;
}
