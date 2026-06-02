import { Stack } from "expo-router";
import { stackHeaderOptions } from "@/theme/navigation";

/**
 * Stack layout for this section. Collapses the folder's nested routes
 * (index / new / [id] / etc.) into a single navigable unit so the parent
 * Tabs.Screen can reference it by the folder name (e.g. "goals"). Without
 * this, expo-router registers each file separately (goals/index, goals/new)
 * and there is no "goals" route for the tab — the "No route named ..." warning.
 */
export default function SectionLayout() {
  return <Stack screenOptions={{ ...stackHeaderOptions, headerShown: false }} />;
}
