import { Stack } from "expo-router";

// Anchor the stack to its list so a deep-pushed detail (`reports/[month]`)
// always sits ABOVE `index`, never replaces it as the stack root. See the
// transactions stack for the dashboard-cross-tab-push incident this prevents.
export const unstable_settings = {
  initialRouteName: "index",
};

export default function NestedStackLayout() {
  return <Stack screenOptions={{ headerShown: false }} />;
}
