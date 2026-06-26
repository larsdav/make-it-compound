import { useEffect, useState } from "react";
import { Image, Pressable, ScrollView, Text, View } from "react-native";
import { useMutation, useQuery } from "@tanstack/react-query";
import * as Haptics from "expo-haptics";
import * as ImagePicker from "expo-image-picker";
import { api } from "@/lib/api";
import { queryKeys } from "@/constants/queryKeys";
import { queryClient } from "@/lib/queryClient";
import { messageForError } from "@/lib/errors/messages";
import { Screen } from "@/components/layout/Screen";
import { Header } from "@/components/layout/Header";
import { Button, CurrencyInput, ErrorState, Input, useToast } from "@/components/ui";
import { FormSkeleton } from "@/components/skeletons";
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
  const [incomeCents, setIncomeCents] = useState<number | null>(null);
  const [incomeTouched, setIncomeTouched] = useState(false);
  // "Complete your paycheck" — pre-tax contributions + gross income.
  const [pretax401kCents, setPretax401kCents] = useState<number | null>(null);
  const [pretaxMatchCents, setPretaxMatchCents] = useState<number | null>(null);
  const [pretaxHsaCents, setPretaxHsaCents] = useState<number | null>(null);
  const [grossIncomeCents, setGrossIncomeCents] = useState<number | null>(null);
  const [paycheckTouched, setPaycheckTouched] = useState(false);
  const [avatarBusy, setAvatarBusy] = useState(false);

  const pickAvatar = async () => {
    if (avatarBusy) return;
    const result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ["images"],
      allowsEditing: true,
      aspect: [1, 1],
      quality: 0.9,
    });
    const asset = result.assets?.[0];
    if (result.canceled || !asset) return;
    setAvatarBusy(true);
    try {
      await api.profile.uploadAvatar(asset.uri, asset.mimeType ?? "image/jpeg");
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      void queryClient.invalidateQueries({ queryKey: queryKeys.profile });
      void queryClient.invalidateQueries({ queryKey: queryKeys.boot });
    } catch (err) {
      toast.show({ message: messageForError(err), variant: "error" });
    } finally {
      setAvatarBusy(false);
    }
  };

  const removeAvatar = async () => {
    if (avatarBusy) return;
    setAvatarBusy(true);
    try {
      await api.profile.deleteAvatar();
      void queryClient.invalidateQueries({ queryKey: queryKeys.profile });
      void queryClient.invalidateQueries({ queryKey: queryKeys.boot });
    } catch (err) {
      toast.show({ message: messageForError(err), variant: "error" });
    } finally {
      setAvatarBusy(false);
    }
  };

  const profile = useQuery({
    queryKey: queryKeys.profile,
    queryFn: api.profile.get,
    staleTime: 5 * 60 * 1000,
  });

  useEffect(() => {
    if (profile.data && name === null) {
      setName(profile.data.fullName ?? "");
      setTimezone(profile.data.preferredTimezone);
      setIncomeCents(profile.data.monthlyIncomeCents);
      setPretax401kCents(profile.data.pretax401kCents);
      setPretaxMatchCents(profile.data.pretaxMatchCents);
      setPretaxHsaCents(profile.data.pretaxHsaCents);
      setGrossIncomeCents(profile.data.grossIncomeCents);
    }
  }, [profile.data, name]);

  const save = useMutation({
    mutationFn: () =>
      api.profile.update({
        fullName: (name ?? "").trim() || null,
        preferredTimezone: timezone,
        // Only send when edited — null clears it (budgets fall back to the
        // income entered at setup).
        ...(incomeTouched ? { monthlyIncomeCents: incomeCents } : {}),
        ...(paycheckTouched
          ? {
              pretax401kCents,
              pretaxMatchCents,
              pretaxHsaCents,
              grossIncomeCents,
            }
          : {}),
      }),
    onSuccess: () => {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      toast.show({ message: "Profile saved.", variant: "success" });
      void queryClient.invalidateQueries({ queryKey: queryKeys.profile });
      void queryClient.invalidateQueries({ queryKey: queryKeys.boot });
      // Budget income syncs from the profile take-home — refresh every
      // method surface so the new number shows immediately.
      void queryClient.invalidateQueries({ queryKey: queryKeys.budgetMethod.targets });
      void queryClient.invalidateQueries({ queryKey: queryKeys.dashboard });
      void queryClient.invalidateQueries({ queryKey: ["budget-method"] });
    },
    onError: (err) => toast.show({ message: messageForError(err), variant: "error" }),
  });

  const deviceTz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const zones = TIMEZONES.includes(deviceTz) ? TIMEZONES : [deviceTz, ...TIMEZONES];

  if (profile.isLoading) {
    return (
      <Screen>
        <Header title="Profile" />
        <FormSkeleton label="Loading profile" fields={2} trailingBlockHeight={160} />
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
        {/* Avatar */}
        <View className="mb-5 items-center">
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Change profile photo"
            onPress={() => void pickAvatar()}
            className="active:opacity-70"
          >
            {profile.data.avatarUrl ? (
              <Image
                source={{ uri: profile.data.avatarUrl }}
                style={{ width: 88, height: 88, borderRadius: 44, backgroundColor: colors.muted }}
              />
            ) : (
              <View
                className="items-center justify-center rounded-full"
                style={{ width: 88, height: 88, backgroundColor: colors.muted }}
              >
                <Text className="font-sans text-3xl font-semibold text-primary">
                  {(profile.data.fullName ?? profile.data.email)[0]?.toUpperCase() ?? "?"}
                </Text>
              </View>
            )}
          </Pressable>
          <Pressable
            accessibilityRole="button"
            onPress={() => void pickAvatar()}
            className="active:opacity-70"
            style={{ minHeight: MIN_TOUCH_TARGET, justifyContent: "center" }}
          >
            <Text className="font-sans text-sm font-semibold text-primary">
              {avatarBusy ? "Uploading…" : profile.data.avatarUrl ? "Change photo" : "Add a photo"}
            </Text>
          </Pressable>
          {profile.data.avatarUrl ? (
            <Pressable
              accessibilityRole="button"
              onPress={() => void removeAvatar()}
              className="active:opacity-70"
              style={{ minHeight: MIN_TOUCH_TARGET, justifyContent: "center" }}
            >
              <Text className="font-sans text-xs text-muted-foreground">Remove photo</Text>
            </Pressable>
          ) : null}
        </View>

        <Input
          label="Display Name"
          value={name ?? ""}
          onChangeText={setName}
          placeholder="Your name"
          maxLength={100}
          textContentType="name"
          autoComplete="name"
          autoCapitalize="words"
          returnKeyType="done"
        />
        <View className="mt-4">
          <Input label="Email" value={profile.data.email} editable={false} style={{ opacity: 0.6 }} />
          <Text className="mt-1 font-sans text-xs text-muted-foreground">
            Email changes go through a verification flow on the web app.
          </Text>
        </View>

        <View className="mt-4">
          <Text className="mb-1 font-sans text-sm font-medium text-foreground">
            Monthly take-home income
          </Text>
          <Text className="mb-2 font-sans text-xs text-muted-foreground">
            After taxes, optional. When set, every budget method uses it as your monthly
            income — for households, everyone&apos;s take-home is combined.
          </Text>
          <CurrencyInput
            valueCents={incomeCents}
            onChangeCents={(cents) => {
              setIncomeTouched(true);
              setIncomeCents(cents);
            }}
            accessibilityLabel="Monthly take-home income"
          />
        </View>

        {/* Complete your paycheck — pre-tax saving (401k / match / HSA) never
            lands in the bank, so a cash-flow view misses it. These reveal the
            REAL savings rate + a sharper FI date (web parity). All optional. */}
        <View className="mt-6 rounded-2xl border border-border p-4">
          <Text className="font-sans text-xs font-bold uppercase tracking-widest" style={{ color: colors.warning }}>
            Complete Your Paycheck
          </Text>
          <Text className="mb-3 mt-1 font-sans text-xs text-muted-foreground">
            Grab your latest paystub — these pre-tax amounts never hit your bank account, so we
            can&apos;t see them automatically. Adding them reveals your true savings rate and a
            sharper path to financial independence. All optional, monthly.
          </Text>
          <Text className="mb-1 font-sans text-sm font-medium text-foreground">401(k) / 403(b)</Text>
          <CurrencyInput
            valueCents={pretax401kCents}
            onChangeCents={(c) => { setPaycheckTouched(true); setPretax401kCents(c); }}
            accessibilityLabel="Monthly 401k or 403b contribution"
          />
          <Text className="mb-1 mt-3 font-sans text-sm font-medium text-foreground">Employer match</Text>
          <CurrencyInput
            valueCents={pretaxMatchCents}
            onChangeCents={(c) => { setPaycheckTouched(true); setPretaxMatchCents(c); }}
            accessibilityLabel="Monthly employer match"
          />
          <Text className="mb-1 mt-3 font-sans text-sm font-medium text-foreground">HSA</Text>
          <CurrencyInput
            valueCents={pretaxHsaCents}
            onChangeCents={(c) => { setPaycheckTouched(true); setPretaxHsaCents(c); }}
            accessibilityLabel="Monthly payroll HSA contribution"
          />
          <Text className="mb-1 mt-3 font-sans text-sm font-medium text-foreground">Gross monthly income</Text>
          <CurrencyInput
            valueCents={grossIncomeCents}
            onChangeCents={(c) => { setPaycheckTouched(true); setGrossIncomeCents(c); }}
            accessibilityLabel="Gross monthly income before taxes"
          />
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
