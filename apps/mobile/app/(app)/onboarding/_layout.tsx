import { Stack } from "expo-router";

/** Stack layout so the onboarding folder collapses to a single "onboarding"
 *  route the parent Tabs.Screen can reference (see sibling section layouts). */
export default function OnboardingLayout() {
  return <Stack screenOptions={{ headerShown: false }} />;
}
