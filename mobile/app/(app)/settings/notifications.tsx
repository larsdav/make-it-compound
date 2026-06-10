import { NotificationPreferencesScreen } from "@/components/NotificationPreferencesScreen";

// Session 3 extracted the body into a shared component so the coach zone's
// notifications route renders the identical screen (same server fields).
export default function NotificationSettingsScreen() {
  return <NotificationPreferencesScreen />;
}
