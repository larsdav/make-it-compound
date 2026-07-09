import { useState } from "react";
import { Pressable, ScrollView, Share, Text, View } from "react-native";
import { useRouter } from "expo-router";
import Constants from "expo-constants";
import * as WebBrowser from "expo-web-browser";
import * as Haptics from "expo-haptics";
import { useMutation, useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { queryKeys } from "@/constants/queryKeys";
import { useAuthStore } from "@/stores/auth";
import { messageForError } from "@/lib/errors/messages";
import { Screen } from "@/components/layout/Screen";
import { ActionSheet, BottomSheet, Button, Input, Skeleton, useToast } from "@/components/ui";
import { colors } from "@/constants/colors";
import { MIN_TOUCH_TARGET } from "@/constants/spacing";

function Row({
  label,
  value,
  loading = false,
  onPress,
  danger = false,
}: {
  label: string;
  value?: string | null;
  loading?: boolean;
  onPress?: () => void;
  danger?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole={onPress ? "button" : undefined}
      onPress={onPress}
      disabled={!onPress}
      className={`flex-row items-center justify-between border-b border-border px-4 ${onPress ? "active:bg-muted" : ""}`}
      style={{ minHeight: MIN_TOUCH_TARGET + 6, backgroundColor: colors.surface }}
    >
      <Text
        className="flex-1 font-sans text-base"
        style={{ color: danger ? colors.danger : colors.foreground }}
      >
        {label}
      </Text>
      {loading ? (
        <Skeleton width={90} height={14} borderRadius={6} />
      ) : value !== undefined ? (
        <Text className="font-sans text-sm text-muted-foreground" numberOfLines={1}>
          {value ?? "—"}
        </Text>
      ) : (
        <Text className="font-sans text-lg text-muted-foreground">›</Text>
      )}
    </Pressable>
  );
}

function SectionTitle({ children }: { children: string }) {
  return (
    <Text className="mb-1 mt-5 px-4 font-sans text-xs font-semibold uppercase text-muted-foreground">
      {children}
    </Text>
  );
}

/**
 * Coach settings — deliberately thin: full practice management (directory
 * profile, billing, branding, slug) stays on the web coach settings page,
 * opened in an in-app browser.
 */
export default function CoachSettingsScreen() {
  const router = useRouter();
  const toast = useToast();
  const signOut = useAuthStore((s) => s.signOut);
  const [signOutOpen, setSignOutOpen] = useState(false);
  const [nameOpen, setNameOpen] = useState(false);
  const [nameDraft, setNameDraft] = useState("");
  const [referOpen, setReferOpen] = useState(false);

  const profile = useQuery({
    queryKey: queryKeys.profile,
    queryFn: api.profile.get,
    staleTime: 10 * 60 * 1000,
  });

  // Coach-refers-coach share surface (mirrors web /coach/settings?tab=refer).
  // Fetched only once the sheet opens — GET /api/coach/referrals get-or-creates
  // the share code, so don't mint codes on every settings visit.
  const referrals = useQuery({
    queryKey: queryKeys.coach.referrals,
    queryFn: api.coach.referrals,
    enabled: referOpen,
    staleTime: 10 * 60 * 1000,
  });

  const saveName = useMutation({
    mutationFn: (fullName: string) => api.profile.update({ fullName }),
    onSuccess: () => {
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
      setNameOpen(false);
      void profile.refetch();
    },
    onError: (err) => toast.show({ message: messageForError(err), variant: "error" }),
  });

  const version = Constants.expoConfig?.version ?? "1.0.0";

  return (
    <Screen>
      <Text className="px-4 py-2 font-sans text-xl font-bold text-foreground">Settings</Text>
      <ScrollView contentContainerStyle={{ paddingBottom: 40 }}>
        <SectionTitle>Account</SectionTitle>
        <Row
          label="Display name"
          value={profile.data?.fullName ?? null}
          loading={profile.isLoading}
          onPress={() => {
            setNameDraft(profile.data?.fullName ?? "");
            setNameOpen(true);
          }}
        />
        <Row label="Email" value={profile.data?.email ?? "—"} loading={profile.isLoading} />
        <Row label="Sign Out" danger onPress={() => setSignOutOpen(true)} />

        <SectionTitle>Notifications</SectionTitle>
        <Row
          label="Notification Preferences"
          onPress={() => router.push("/(coach)/settings/notifications")}
        />

        <SectionTitle>My Practice</SectionTitle>
        <Row
          label="Manage your coach profile"
          onPress={() =>
            void WebBrowser.openBrowserAsync("https://makeitcompound.com/coach/settings")
          }
        />
        <Row label="Refer a Coach" onPress={() => setReferOpen(true)} />

        <SectionTitle>Legal</SectionTitle>
        <Row
          label="Privacy Policy"
          onPress={() => void WebBrowser.openBrowserAsync("https://makeitcompound.com/privacy")}
        />
        <Row
          label="Terms of Service"
          onPress={() => void WebBrowser.openBrowserAsync("https://makeitcompound.com/terms")}
        />

        <SectionTitle>About</SectionTitle>
        <Row label="Version" value={version} />
      </ScrollView>

      {/* Display-name editor */}
      <BottomSheet isOpen={nameOpen} onClose={() => setNameOpen(false)} snapPoints={[0.35, 0.6]}>
        <View className="px-4">
          <Text className="mb-3 font-sans text-lg font-semibold text-foreground">Display name</Text>
          <Input
            value={nameDraft}
            onChangeText={setNameDraft}
            placeholder="Your name"
            maxLength={120}
            autoCapitalize="words"
          />
          <View className="mt-4 pb-6">
            <Button
              onPress={() => saveName.mutate(nameDraft.trim())}
              loading={saveName.isPending}
              disabled={nameDraft.trim().length === 0}
            >
              Save
            </Button>
          </View>
        </View>
      </BottomSheet>

      {/* Refer-a-Coach sheet — link + stats + native share (coach-own data;
          mirrors the web /coach/settings?tab=refer card). */}
      <BottomSheet isOpen={referOpen} onClose={() => setReferOpen(false)} snapPoints={[0.5, 0.75]}>
        <View className="px-4 pb-6">
          <Text className="mb-1 font-sans text-lg font-semibold text-foreground">Refer a Coach</Text>
          <Text className="mb-4 font-sans text-sm text-muted-foreground">
            Give a month, get a month. When a coach joins with your link and starts a
            paid plan, you both get a free month.
          </Text>
          {referrals.isLoading ? (
            <View>
              <Skeleton width={220} height={16} borderRadius={6} />
              <View className="mt-3">
                <Skeleton width={140} height={14} borderRadius={6} />
              </View>
            </View>
          ) : referrals.isError ? (
            <View>
              <Text className="mb-3 font-sans text-sm text-muted-foreground">
                {messageForError(referrals.error)}
              </Text>
              <Button onPress={() => void referrals.refetch()}>Try Again</Button>
            </View>
          ) : referrals.data ? (
            <View>
              <Text
                className="mb-3 font-sans text-sm text-foreground"
                numberOfLines={1}
                selectable
              >
                {referrals.data.url}
              </Text>
              <Text className="mb-4 font-sans text-xs text-muted-foreground">
                {referrals.data.pendingCount} applied via your link ·{" "}
                {referrals.data.rewardedCount} free month
                {referrals.data.rewardedCount === 1 ? "" : "s"} earned ·{" "}
                {referrals.data.rewardedThisYear}/{referrals.data.cap} this year
              </Text>
              <Button
                onPress={() => {
                  void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
                  void Share.share({ message: referrals.data.url });
                }}
              >
                Share Link
              </Button>
              <Text className="mt-3 font-sans text-xs text-muted-foreground">
                Rewards need the referred coach&apos;s first paid charge — trials alone
                don&apos;t qualify. No self-referrals.
              </Text>
            </View>
          ) : null}
        </View>
      </BottomSheet>

      <ActionSheet
        isOpen={signOutOpen}
        onClose={() => setSignOutOpen(false)}
        title="Sign out of Compound on this device?"
        actions={[
          {
            label: "Sign Out",
            variant: "danger",
            onPress: () => {
              void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
              void signOut();
            },
          },
        ]}
      />
    </Screen>
  );
}
