import { useEffect, useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import { useMutation, useQuery } from "@tanstack/react-query";
import * as Haptics from "expo-haptics";
import { api } from "@/lib/api";
import { queryKeys } from "@/constants/queryKeys";
import { queryClient } from "@/lib/queryClient";
import { messageForError } from "@/lib/errors/messages";
import { Screen } from "@/components/layout/Screen";
import { Header } from "@/components/layout/Header";
import { Button, ErrorState, Input, Skeleton, useToast } from "@/components/ui";
import { colors } from "@/constants/colors";
import { MIN_TOUCH_TARGET } from "@/constants/spacing";

/** Common US zones first (the product is US-only today), device zone added
 *  dynamically. Timezone drives month boundaries + push quiet hours. */
const TIMEZONES = [
  "America/New_York",
  "America/Chicago",
  "America/Denver",
  "America/Phoenix",
  "America/Los_Angeles",
  "America/Anchorage",
  "Pacific/Honolulu",
];

export default function ProfileSettingsScreen() {
  const toast = useToast();
  const [name, setName] = useState<string | null>(null);
  const [timezone, setTimezone] = useState<string | null>(null);

  const profile = useQuery({
    queryKey: queryKeys.profile,
    queryFn: api.profile.get,
    staleTime: 5 * 60 * 1000,
  });

  useEffect(() => {
    if (profile.data && name === null) {
      setName(profile.data.fullName ?? "");
      setTimezone(profile.data.preferredTimezone);
    }
  }, [profile.data, name]);

  const save = useMutation({
    mutationFn: () =>
      api.profile.update({
        fullName: (name ?? "").trim() || null,
        preferredTimezone: timezone,
      }),
    onSuccess: () => {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      toast.show({ message: "Profile saved.", variant: "success" });
      void queryClient.invalidateQueries({ queryKey: queryKeys.profile });
      void queryClient.invalidateQueries({ queryKey: queryKeys.boot });
    },
    onError: (err) => toast.show({ message: messageForError(err), variant: "error" }),
  });

  const deviceTz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const zones = TIMEZONES.includes(deviceTz) ? TIMEZONES : [deviceTz, ...TIMEZONES];

  if (profile.isLoading) {
    return (
      <Screen>
        <Header title="Profile" />
        <View className="gap-4 px-4 pt-4">
          <Skeleton width="100%" height={48} borderRadius={12} />
          <Skeleton width="100%" height={48} borderRadius={12} />
          <Skeleton width="100%" height={160} borderRadius={12} />
        </View>
      </Screen>
    );
  }
  if (profile.isError || !profile.data) {
    return (
      <Screen>
        <Header title="Profile" />
        <ErrorState onRetry={() => void profile.refetch()} />
      </Screen>
    );
  }

  return (
    <Screen keyboardAware>
      <Header title="Profile" />
      <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 40 }} keyboardShouldPersistTaps="handled">
        <Input
          label="Display name"
          value={name ?? ""}
          onChangeText={setName}
          placeholder="Your name"
          maxLength={100}
        />
        <View className="mt-4">
          <Input label="Email" value={profile.data.email} editable={false} style={{ opacity: 0.6 }} />
          <Text className="mt-1 font-sans text-xs text-muted-foreground">
            Email changes go through a verification flow on the web app.
          </Text>
        </View>

        <Text className="mb-1 mt-5 font-sans text-sm font-medium text-foreground">Timezone</Text>
        <Text className="mb-2 font-sans text-xs text-muted-foreground">
          Sets your budgeting month and notification quiet hours.
        </Text>
        {zones.map((tz) => (
          <Pressable
            key={tz}
            accessibilityRole="button"
            accessibilityState={{ selected: timezone === tz }}
            onPress={() => setTimezone(tz)}
            className="flex-row items-center justify-between border-b border-border active:bg-muted"
            style={{ minHeight: MIN_TOUCH_TARGET }}
          >
            <Text className="font-sans text-base text-foreground">{tz.replace(/_/g, " ")}</Text>
            {timezone === tz ? <Text style={{ color: colors.primary }}>✓</Text> : null}
          </Pressable>
        ))}

        <View className="mt-6">
          <Button onPress={() => save.mutate()} loading={save.isPending}>
            Save
          </Button>
        </View>
      </ScrollView>
    </Screen>
  );
}
