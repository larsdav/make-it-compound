import { useState } from "react";
import { ScrollView, Switch, Text, View } from "react-native";
import * as Haptics from "expo-haptics";
import { supabase } from "@/lib/supabase";
import { useCurrentUser } from "@/hooks/useCurrentUser";
import { useBiometricLock } from "@/hooks/useBiometricLock";
import { Screen } from "@/components/layout/Screen";
import { Header } from "@/components/layout/Header";
import { Button, Card, useToast } from "@/components/ui";
import { colors } from "@/constants/colors";

export default function SecuritySettingsScreen() {
  const toast = useToast();
  const { user } = useCurrentUser();
  const biometric = useBiometricLock();
  const [signingOutOthers, setSigningOutOthers] = useState(false);

  const signOutOthers = async () => {
    setSigningOutOthers(true);
    try {
      const { error } = await supabase.auth.signOut({ scope: "others" });
      if (error) throw error;
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      toast.show({ message: "Signed out everywhere else.", variant: "success" });
    } catch {
      toast.show({ message: "Couldn't sign out other devices. Try again.", variant: "error" });
    } finally {
      setSigningOutOthers(false);
    }
  };

  return (
    <Screen>
      <Header title="Security" />
      <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 40 }}>
        <Card style={{ marginBottom: 12 }}>
          <View className="flex-row items-center justify-between">
            <View className="flex-1 pr-3">
              <Text className="font-sans text-base font-semibold text-foreground">
                {biometric.label} unlock
              </Text>
              <Text className="mt-1 font-sans text-xs text-muted-foreground">
                {biometric.isAvailable
                  ? "Require a biometric check when reopening the app."
                  : "Not available on this device."}
              </Text>
            </View>
            <Switch
              value={biometric.enabled}
              disabled={!biometric.isAvailable}
              onValueChange={(v) => void biometric.setEnabled(v)}
              trackColor={{ true: colors.primary }}
            />
          </View>
        </Card>

        <Card>
          <Text className="font-sans text-base font-semibold text-foreground">Active sessions</Text>
          <Text className="mt-1 font-sans text-sm text-muted-foreground">
            Signed in as {user?.email ?? "—"} on this device. If you&apos;ve signed in anywhere you
            don&apos;t recognize, sign out all other devices below.
          </Text>
          <View className="mt-4">
            <Button variant="secondary" loading={signingOutOthers} onPress={() => void signOutOthers()}>
              Sign out all other devices
            </Button>
          </View>
        </Card>
      </ScrollView>
    </Screen>
  );
}
