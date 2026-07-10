import { Stack } from "expo-router";

// Anchor the stack to the list. The budget tab pushes `/(app)/budget/category/[id]`
// (a route inside THIS tab's stack) from the envelope list; without an anchor
// expo-router would make the detail screen the stack ROOT, stranding the
// Budget tab on a category with no list beneath it and no way back — the same
// class of bug the transactions/goals stacks guard against (2026-06-22).
export const unstable_settings = {
  initialRouteName: "index",
};

export default function NestedStackLayout() {
  return <Stack screenOptions={{ headerShown: false }} />;
}
