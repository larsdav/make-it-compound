import { useState } from "react";
import { Pressable, ScrollView, Switch, Text, View } from "react-native";
import { useRouter } from "expo-router";
import Constants from "expo-constants";
import * as WebBrowser from "expo-web-browser";
import * as Sharing from "expo-sharing";
import { File, Paths } from "expo-file-system";
import * as Haptics from "expo-haptics";
import { currentMonthKey, formatDate } from "@compound/shared";
import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { queryKeys } from "@/constants/queryKeys";
import { useCurrentUser } from "@/hooks/useCurrentUser";
import { useAuthStore } from "@/stores/auth";
import { useBiometricLock } from "@/hooks/useBiometricLock";
import { messageForError } from "@/lib/errors/messages";
import { ensureStepUp } from "@/lib/step-up";
import { ApiError } from "@/lib/api";
import { Screen } from "@/components/layout/Screen";
import { Header } from "@/components/layout/Header";
import { StepUpSheet } from "@/components/StepUpSheet";
import { ActionSheet, useToast } from "@/components/ui";
import { colors } from "@/constants/colors";
import { useTheme, type ThemeMode } from "@/contexts/ThemeContext";
import { MIN_TOUCH_TARGET } from "@/constants/spacing";

const PLAN_LABEL: Record<string, string> = {
  free_trial: "Free trial",
  monthly: "Monthly plan",
  annual: "Annual plan",
  legacy_free: "Free (legacy)",
};

function Row({
  label,
  value,
  onPress,
  right,
  danger = false,
}: {
  label: string;
  value?: string | null;
  onPress?: () => void;
  right?: React.ReactNode;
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
      {right ??
        (value !== undefined ? (
          <Text className="font-sans text-sm text-muted-foreground" numberOfLines={1}>
            {value ?? "—"}
          </Text>
        ) : (
          <Text className="font-sans text-lg text-muted-foreground">›</Text>
        ))}
    </Pressable>
  );
}

const THEME_OPTIONS: { value: ThemeMode; label: string }[] = [
  { value: "system", label: "System" },
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
];

/** Segmented System/Light/Dark picker. "System" follows the device theme. */
function AppearancePicker() {
  const { mode, setMode } = useTheme();
  return (
    <View
      className="flex-row items-center border-b border-border px-4 py-2"
      style={{ minHeight: MIN_TOUCH_TARGET + 6, backgroundColor: colors.surface }}
    >
      <Text className="flex-1 font-sans text-base" style={{ color: colors.foreground }}>
        Theme
      </Text>
      <View className="flex-row overflow-hidden rounded-lg border border-border">
        {THEME_OPTIONS.map((opt) => {
          const selected = mode === opt.value;
          return (
            <Pressable
              key={opt.value}
              accessibilityRole="button"
              accessibilityState={{ selected }}
              onPress={() => {
                void Haptics.selectionAsync();
                setMode(opt.value);
              }}
              className={selected ? "bg-primary" : "bg-surface"}
              style={{ minHeight: MIN_TOUCH_TARGET, justifyContent: "center", paddingHorizontal: 14 }}
            >
              <Text
                className="font-sans text-sm font-medium"
                style={{ color: selected ? colors.onPrimary : colors.mutedForeground }}
              >
                {opt.label}
              </Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

function SectionTitle({ children }: { children: string }) {
  return (
    <Text className="mb-1 mt-5 px-4 font-sans text-xs font-semibold uppercase text-muted-foreground">
      {children}
    </Text>
  );
}

export default function SettingsScreen() {
  const router = useRouter();
  const toast = useToast();
  const { user, profile, subscription } = useCurrentUser();
  const signOut = useAuthStore((s) => s.signOut);
  const biometric = useBiometricLock();
  const [signOutOpen, setSignOutOpen] = useState(false);
  const [deleteWarnOpen, setDeleteWarnOpen] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [archiveFormatOpen, setArchiveFormatOpen] = useState(false);
  const [archiveRequesting, setArchiveRequesting] = useState(false);
  const [stepUpOpen, setStepUpOpen] = useState(false);
  const [pendingArchiveFormat, setPendingArchiveFormat] = useState<"json" | "csv" | null>(null);

  const requestArchive = async (format: "json" | "csv") => {
    if (archiveRequesting) return;
    setArchiveRequesting(true);
    try {
      await api.account.requestExport(format);
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      toast.show({
        message: "Archive queued — you'll get an email with the download link shortly.",
        variant: "success",
      });
      setPendingArchiveFormat(null);
    } catch (err) {
      if (err instanceof ApiError && err.code === "step_up_required") {
        setPendingArchiveFormat(format);
        setStepUpOpen(true);
        return;
      }
      toast.show({ message: messageForError(err), variant: "error" });
    } finally {
      setArchiveRequesting(false);
    }
  };

  const startArchive = async (format: "json" | "csv") => {
    const status = await ensureStepUp();
    if (status === "needs_code") {
      setPendingArchiveFormat(format);
      setStepUpOpen(true);
      return;
    }
    void requestArchive(format);
  };

  const household = useQuery({
    queryKey: queryKeys.household,
    queryFn: api.household.get,
    staleTime: 15 * 60 * 1000,
  });
  const memberCount = household.data?.members.length ?? 0;

  const openPortal = async () => {
    try {
      const { url } = await api.billing.portalUrl();
      await WebBrowser.openBrowserAsync(url);
    } catch (err) {
      toast.show({ message: messageForError(err), variant: "error" });
    }
  };

  const exportData = async () => {
    if (exporting) return;
    setExporting(true);
    try {
      const month = currentMonthKey();
      const csv = await api.transactions.exportCsv(month);
      const file = new File(Paths.cache, `compound-transactions-${month}.csv`);
      if (file.exists) file.delete();
      file.write(csv);
      await Sharing.shareAsync(file.uri, { mimeType: "text/csv" });
    } catch (err) {
      toast.show({ message: messageForError(err), variant: "error" });
    } finally {
      setExporting(false);
    }
  };

  const version = Constants.expoConfig?.version ?? "1.0.0";

  return (
    <Screen>
      <Header title="Settings" />
      <ScrollView contentContainerStyle={{ paddingBottom: 40 }}>
        <SectionTitle>Account</SectionTitle>
        <Row label="Profile" onPress={() => router.push("/(app)/settings/profile")} />
        <Row label="Email" value={user?.email ?? "—"} />
        <Row label="Sign Out" danger onPress={() => setSignOutOpen(true)} />

        <SectionTitle>Subscription</SectionTitle>
        <Row
          label={PLAN_LABEL[subscription?.plan ?? ""] ?? "No plan"}
          value={
            subscription?.currentPeriodEndsAt
              ? `Renews ${formatDate(subscription.currentPeriodEndsAt)}`
              : subscription?.trialEndsAt
                ? `Trial ends ${formatDate(subscription.trialEndsAt)}`
                : null
          }
        />
        <Row label="Manage Subscription" onPress={() => void openPortal()} />
        <Row label="Plan Details" onPress={() => router.push("/(app)/settings/subscription")} />

        <SectionTitle>Household</SectionTitle>
        <Row
          label={memberCount > 1 ? `${memberCount} members` : "Just you"}
          onPress={() => router.push("/(app)/settings/household")}
          right={<Text className="font-sans text-lg text-muted-foreground">›</Text>}
        />

        <SectionTitle>Money</SectionTitle>
        <Row label="Budget Method" onPress={() => router.push("/(app)/settings/budget-method")} />
        {/* Budget targets are edited from the Budget tab (web parity,
            2026-06-12) — the screens live on, reached from there. */}
        <Row label="Categories" onPress={() => router.push("/(app)/settings/categories")} />
        <Row label="Auto-Categorization Rules" onPress={() => router.push("/(app)/settings/rules")} />
        <Row label="Never Auto-Categorize" onPress={() => router.push("/(app)/settings/auto-categorize")} />
        <Row label="Pay Schedule" onPress={() => router.push("/(app)/settings/pay-schedule")} />
        <Row label="Tax Summary" onPress={() => router.push("/(app)/taxes")} />
        <Row label="Interest Paid" onPress={() => router.push("/(app)/interest")} />
        <Row label="Compound Calculator" onPress={() => router.push("/(app)/calculator")} />

        <SectionTitle>Appearance</SectionTitle>
        <AppearancePicker />

        <SectionTitle>Security</SectionTitle>
        <Row
          label={`${biometric.label} unlock`}
          right={
            <Switch
              value={biometric.enabled}
              disabled={!biometric.isAvailable}
              onValueChange={(v) => void biometric.setEnabled(v)}
              trackColor={{ true: colors.primary }}
            />
          }
        />
        <Row label="Active Sessions" onPress={() => router.push("/(app)/settings/security")} />

        <SectionTitle>Notifications</SectionTitle>
        <Row label="Notification Preferences" onPress={() => router.push("/(app)/settings/notifications")} />

        <SectionTitle>Data</SectionTitle>
        <Row label={exporting ? "Preparing export..." : "Export this month (CSV)"} onPress={() => void exportData()} />
        <Row
          label={archiveRequesting ? "Requesting archive..." : "Request full data archive"}
          onPress={() => setArchiveFormatOpen(true)}
        />
        <Row label="Delete my account" danger onPress={() => setDeleteWarnOpen(true)} />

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
        <Row label="Version" value={`${version} (${profile ? "signed in" : "guest"})`} />
      </ScrollView>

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
      {/* Full-archive format choice (step-up gated server-side) */}
      <ActionSheet
        isOpen={archiveFormatOpen}
        onClose={() => setArchiveFormatOpen(false)}
        title="Your full archive is generated in the background and emailed to you."
        actions={[
          {
            label: "JSON (machine-readable)",
            onPress: () => {
              setArchiveFormatOpen(false);
              void startArchive("json");
            },
          },
          {
            label: "CSV (spreadsheets)",
            onPress: () => {
              setArchiveFormatOpen(false);
              void startArchive("csv");
            },
          },
        ]}
      />
      <StepUpSheet
        isOpen={stepUpOpen}
        onClose={() => setStepUpOpen(false)}
        actionLabel="export your full data archive"
        onVerified={() => {
          if (pendingArchiveFormat) void requestArchive(pendingArchiveFormat);
        }}
      />
      <ActionSheet
        isOpen={deleteWarnOpen}
        onClose={() => setDeleteWarnOpen(false)}
        title="Deleting your account erases your data after a grace period. This can't be undone."
        actions={[
          {
            label: "Continue to Delete",
            variant: "danger",
            onPress: () => router.push("/(app)/settings/delete-account"),
          },
        ]}
      />
    </Screen>
  );
}
