import { Stack } from "expo-router";

// Anchor the stack to the list. The dashboard pushes `/(app)/transactions/[id]`
// (a route inside THIS tab's stack) from the Home tab; without an anchor
// expo-router makes the detail the stack ROOT, stranding the Transactions tab
// on a transaction with no list beneath it and no way back. The anchor forces
// `index` under any deep-pushed detail. (2026-06-22)
export const unstable_settings = {
  initialRouteName: "index",
};

export default function NestedStackLayout() {
  return <Stack screenOptions={{ headerShown: false }} />;
}
