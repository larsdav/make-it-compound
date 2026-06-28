import { useCallback, useRef, useState } from "react";
import { type TextInput } from "react-native";
import { Pressable, RefreshControl, ScrollView, Switch, Text, View } from "react-native";
import { useRouter } from "expo-router";
import { useMutation, useQuery } from "@tanstack/react-query";
import * as Haptics from "expo-haptics";
import { formatDate } from "@compound/shared";
import { api, ApiError } from "@/lib/api";
import { queryKeys } from "@/constants/queryKeys";
import { queryClient } from "@/lib/queryClient";
import { ensureStepUp } from "@/lib/step-up";
import { messageForError } from "@/lib/errors/messages";
import { useCurrentUser } from "@/hooks/useCurrentUser";
import { useBiometricLock } from "@/hooks/useBiometricLock";
import { Screen } from "@/components/layout/Screen";
import { Header } from "@/components/layout/Header";
import { StepUpSheet } from "@/components/StepUpSheet";
import { Badge, Button, Card, Input, SkeletonRow, useToast } from "@/components/ui";
import { PasswordRequirements } from "@/components/PasswordRequirements";
import { passwordMeetsPolicy } from "@compound/shared";
import { supabase, verifyCurrentPassword } from "@/lib/supabase";
import { isPasswordPwned, BREACHED_PASSWORD_MESSAGE } from "@/lib/pwned-password";
import { colors } from "@/constants/colors";
import { MIN_TOUCH_TARGET } from "@/constants/spacing";

export default function SecuritySettingsScreen() {
  const router = useRouter();
  const toast = useToast();
  const { user } = useCurrentUser();
  const biometric = useBiometricLock();
  const [stepUpOpen, setStepUpOpen] = useState(false);
  // The gated action to re-run once step-up succeeds.
  const [retry, setRetry] = useState<(() => void) | null>(null);

  const sessions = useQuery({
    queryKey: queryKeys.sessions,
    queryFn: api.sessions.list,
    staleTime: 60 * 1000,
  });

  /** Run a gated action: pre-mint from the current session when possible,
   *  pop the TOTP sheet when the server wants a fresh challenge. */
  const runGated = useCallback(
    async (action: () => void) => {
      const status = await ensureStepUp();
      if (status === "ok") {
        action();
        return;
      }
      if (status === "mfa_not_enrolled") {
        // No factor — server gates no-op for these users; just run it.
        action();
        return;
      }
      setRetry(() => action);
      setStepUpOpen(true);
    },
    [],
  );

  const onGatedError = useCallback(
    (err: unknown, retryAction: () => void) => {
      if (err instanceof ApiError && err.code === "step_up_required") {
        setRetry(() => retryAction);
        setStepUpOpen(true);
        return;
      }
      toast.show({ message: messageForError(err), variant: "error" });
    },
    [toast],
  );

  const [passwordOpen, setPasswordOpen] = useState(false);
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const newPasswordRef = useRef<TextInput>(null);
  const confirmPasswordRef = useRef<TextInput>(null);

  // Whether a password already exists (user_metadata.has_password, stamped
  // on every set) — changing one requires the current password, mirroring
  // the web setPasswordAction.
  const hasPassword = useQuery({
    queryKey: queryKeys.hasPassword,
    queryFn: async () =>
      (await supabase.auth.getUser()).data.user?.user_metadata?.has_password === true,
    staleTime: 60 * 1000,
  });

  const resetPasswordForm = () => {
    setPasswordOpen(false);
    setCurrentPassword("");
    setNewPassword("");
    setConfirmPassword("");
  };

  const savePassword = useMutation({
    mutationFn: async ({ current, next }: { current: string; next: string }) => {
      const { data } = await supabase.auth.getUser();
      const email = data.user?.email;
      if (data.user?.user_metadata?.has_password === true) {
        if (!email || !(await verifyCurrentPassword(email, current))) {
          throw new Error("wrong_current_password");
        }
      }
      // Reject known-breached passwords (HIBP k-anonymity, fail-open).
      if (await isPasswordPwned(next)) {
        throw new Error("pwned_password");
      }
      const { error } = await supabase.auth.updateUser({
        password: next,
        // Stamp that a password now exists — future changes require it.
        data: { has_password: true },
      });
      if (error) throw error;
    },
    onSuccess: () => {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      toast.show({ message: "Password saved. You can now sign in with it.", variant: "success" });
      resetPasswordForm();
      void queryClient.invalidateQueries({ queryKey: queryKeys.hasPassword });
    },
    onError: (err) => {
      const message =
        err instanceof Error && err.message === "wrong_current_password"
          ? "Current password is incorrect."
          : err instanceof Error && err.message === "pwned_password"
            ? BREACHED_PASSWORD_MESSAGE
            : "Couldn't set the password. Pick a different one and try again.";
      toast.show({ message, variant: "error" });
    },
  });

  const passwordSaveDisabled =
    !passwordMeetsPolicy(newPassword) ||
    confirmPassword !== newPassword ||
    confirmPassword.length === 0 ||
    (hasPassword.data === true && currentPassword.length === 0);

  const revoke = useMutation({
    mutationFn: (id: string) => api.sessions.revoke(id),
    onSuccess: () => {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      void queryClient.invalidateQueries({ queryKey: queryKeys.sessions });
    },
    onError: (err, id) => onGatedError(err, () => revoke.mutate(id)),
  });

  const revokeOthers = useMutation({
    mutationFn: api.sessions.revokeOthers,
    onSuccess: (res) => {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      toast.show({
        message: res.revoked > 0 ? `Signed out ${res.revoked} other ${res.revoked === 1 ? "session" : "sessions"}.` : "No other sessions to sign out.",
        variant: "success",
      });
      void queryClient.invalidateQueries({ queryKey: queryKeys.sessions });
    },
    onError: (err) => onGatedError(err, () => revokeOthers.mutate()),
  });

  const rows = sessions.data?.sessions ?? [];

  return (
    <Screen>
      <Header title="Security" />
      <ScrollView
        contentContainerStyle={{ padding: 16, paddingBottom: 40 }}
        refreshControl={
          <RefreshControl
            refreshing={sessions.isRefetching}
            onRefresh={() => void sessions.refetch()}
            tintColor={colors.primary}
          />
        }
      >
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

        {/* Two-factor authentication */}
        <Card style={{ marginBottom: 12 }}>
          <Text className="font-sans text-base font-semibold text-foreground">
            Two-factor authentication
          </Text>
          <Text className="mt-1 font-sans text-sm text-muted-foreground">
            Protect your account with an authenticator app, and keep recovery codes for a lost
            device.
          </Text>
          <Pressable
            accessibilityRole="button"
            onPress={() => router.push("/(app)/settings/mfa")}
            className="mt-2 active:opacity-70"
            style={{ minHeight: MIN_TOUCH_TARGET, justifyContent: "center" }}
          >
            <Text className="font-sans text-sm font-semibold text-primary">
              Manage two-factor & recovery codes →
            </Text>
          </Pressable>
        </Card>

        {/* Optional password (2026-06-12) — unlocks the "use a password"
            door on web /login and this app's login screen. Magic link
            always keeps working; recovery = sign in with a link, set a new
            password here. */}
        <Card style={{ marginBottom: 12 }}>
          <Text className="font-sans text-base font-semibold text-foreground">Password</Text>
          <Text className="mt-1 font-sans text-sm text-muted-foreground">
            Optional — set a password to sign in without the email round-trip.
          </Text>
          {passwordOpen ? (
            <View className="mt-3">
              {hasPassword.data === true ? (
                <View className="mb-3">
                  <Input
                    label="Current Password"
                    secureTextEntry
                    autoCapitalize="none"
                    autoCorrect={false}
                    autoComplete="current-password"
                    value={currentPassword}
                    onChangeText={setCurrentPassword}
                    returnKeyType="next"
                    onSubmitEditing={() => newPasswordRef.current?.focus()}
                  />
                </View>
              ) : null}
              <Input
                ref={newPasswordRef}
                label="New Password"
                secureTextEntry
                autoCapitalize="none"
                autoCorrect={false}
                autoComplete="new-password"
                value={newPassword}
                onChangeText={setNewPassword}
                returnKeyType="next"
                onSubmitEditing={() => confirmPasswordRef.current?.focus()}
              />
              <PasswordRequirements password={newPassword} />
              <View className="mt-3">
                <Input
                  ref={confirmPasswordRef}
                  label="Repeat New Password"
                  secureTextEntry
                  autoCapitalize="none"
                  autoCorrect={false}
                  autoComplete="new-password"
                  value={confirmPassword}
                  onChangeText={setConfirmPassword}
                  returnKeyType="done"
                  onSubmitEditing={() => {
                    if (!passwordSaveDisabled) {
                      void runGated(() =>
                        savePassword.mutate({ current: currentPassword, next: newPassword }),
                      );
                    }
                  }}
                />
              </View>
              {confirmPassword.length > 0 && confirmPassword !== newPassword ? (
                <Text className="mt-1 font-sans text-xs" style={{ color: colors.danger }}>
                  Passwords don&apos;t match yet.
                </Text>
              ) : null}
              <View className="mt-3 flex-row gap-2">
                <View className="flex-1">
                  <Button
                    variant="primary"
                    loading={savePassword.isPending}
                    disabled={passwordSaveDisabled}
                    onPress={() =>
                      void runGated(() =>
                        savePassword.mutate({ current: currentPassword, next: newPassword }),
                      )
                    }
                  >
                    Save
                  </Button>
                </View>
                <View className="flex-1">
                  <Button variant="ghost" onPress={resetPasswordForm}>
                    Cancel
                  </Button>
                </View>
              </View>
            </View>
          ) : (
            <Pressable
              accessibilityRole="button"
              onPress={() => setPasswordOpen(true)}
              className="mt-2 active:opacity-70"
              style={{ minHeight: MIN_TOUCH_TARGET, justifyContent: "center" }}
            >
              <Text className="font-sans text-sm font-semibold text-primary">
                {hasPassword.data === true ? "Change password →" : "Set a password →"}
              </Text>
            </Pressable>
          )}
        </Card>

        {/* Active sessions */}
        <Card>
          <Text className="font-sans text-base font-semibold text-foreground">Active sessions</Text>
          <Text className="mt-1 font-sans text-xs text-muted-foreground">
            Signed in as {user?.email ?? "—"}.
          </Text>
          {sessions.isLoading ? (
            <View className="mt-2">
              <SkeletonRow />
              <SkeletonRow />
            </View>
          ) : (
            rows.map((s) => (
              <View
                key={s.id}
                className="mt-3 flex-row items-center justify-between border-t border-border pt-3"
              >
                <View className="flex-1 pr-2">
                  <View className="flex-row items-center gap-2">
                    <Text className="font-sans text-sm font-medium text-foreground" numberOfLines={1}>
                      {s.deviceLabel ?? "Unknown device"}
                    </Text>
                    {s.isCurrent ? <Badge label="This Device" variant="info" /> : null}
                  </View>
                  <Text className="font-sans text-xs text-muted-foreground">
                    Last active {formatDate(s.lastActiveAt)}
                    {s.ip ? ` · ${s.ip}` : ""}
                  </Text>
                </View>
                {!s.isCurrent ? (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="Revoke session"
                    onPress={() => void runGated(() => revoke.mutate(s.id))}
                    className="items-center justify-center active:opacity-70"
                    style={{ minHeight: MIN_TOUCH_TARGET, minWidth: MIN_TOUCH_TARGET }}
                  >
                    <Text className="font-sans text-sm font-medium" style={{ color: colors.danger }}>
                      Revoke
                    </Text>
                  </Pressable>
                ) : null}
              </View>
            ))
          )}
          <View className="mt-4">
            <Button
              variant="secondary"
              loading={revokeOthers.isPending}
              onPress={() => void runGated(() => revokeOthers.mutate())}
            >
              Sign out all other devices
            </Button>
          </View>
        </Card>
      </ScrollView>

      <StepUpSheet
        isOpen={stepUpOpen}
        onClose={() => setStepUpOpen(false)}
        actionLabel="manage your sessions"
        onVerified={() => {
          retry?.();
          setRetry(null);
        }}
      />
    </Screen>
  );
}
