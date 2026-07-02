import { useCallback, useState } from "react";
import { Linking, Pressable, ScrollView, Text, View } from "react-native";
import * as Clipboard from "expo-clipboard";
import * as Haptics from "expo-haptics";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/lib/supabase";
import { api, ApiError } from "@/lib/api";
import { queryKeys } from "@/constants/queryKeys";
import { queryClient } from "@/lib/queryClient";
import { ensureStepUp } from "@/lib/step-up";
import { messageForError } from "@/lib/errors/messages";
import { Screen } from "@/components/layout/Screen";
import { Header } from "@/components/layout/Header";
import { StepUpSheet } from "@/components/StepUpSheet";
import { ActionSheet, Badge, Button, Card, Input, Skeleton, useToast } from "@/components/ui";
import { colors } from "@/constants/colors";
import { MIN_TOUCH_TARGET } from "@/constants/spacing";

interface EnrollState {
  factorId: string;
  secret: string;
  uri: string;
}

export default function MfaSettingsScreen() {
  const toast = useToast();
  const [enroll, setEnroll] = useState<EnrollState | null>(null);
  const [enrollCode, setEnrollCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [unenrollOpen, setUnenrollOpen] = useState(false);
  const [stepUpOpen, setStepUpOpen] = useState(false);
  const [retry, setRetry] = useState<(() => void) | null>(null);
  const [newCodes, setNewCodes] = useState<string[] | null>(null);

  const factors = useQuery({
    queryKey: queryKeys.mfaFactors,
    queryFn: async () => {
      const { data, error } = await supabase.auth.mfa.listFactors();
      if (error) throw error;
      return data;
    },
    staleTime: 60 * 1000,
  });
  const recovery = useQuery({
    queryKey: queryKeys.recoveryCodes,
    queryFn: api.auth.recoveryCodeStatus,
    staleTime: 5 * 60 * 1000,
  });

  const verifiedFactor = factors.data?.totp.find((f) => f.status === "verified") ?? null;

  const startEnroll = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const { data, error } = await supabase.auth.mfa.enroll({ factorType: "totp" });
      if (error) throw error;
      setEnroll({
        factorId: data.id,
        secret: data.totp.secret,
        uri: data.totp.uri,
      });
    } catch (err) {
      toast.show({ message: messageForError(err), variant: "error" });
    } finally {
      setBusy(false);
    }
  };

  const confirmEnroll = async () => {
    if (!enroll || enrollCode.length !== 6 || busy) return;
    setBusy(true);
    try {
      const challenge = await supabase.auth.mfa.challenge({ factorId: enroll.factorId });
      if (challenge.error) throw challenge.error;
      const verify = await supabase.auth.mfa.verify({
        factorId: enroll.factorId,
        challengeId: challenge.data.id,
        code: enrollCode,
      });
      if (verify.error) throw verify.error;
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      setEnroll(null);
      setEnrollCode("");
      toast.show({ message: "Two-factor authentication is on. 🎉", variant: "success" });
      void queryClient.invalidateQueries({ queryKey: queryKeys.mfaFactors });
      // First-time enrollment: issue the initial recovery codes (step-up
      // freshly satisfied by the verify we just did).
      try {
        const res = await api.auth.regenerateRecoveryCodes();
        setNewCodes(res.codes);
        void queryClient.invalidateQueries({ queryKey: queryKeys.recoveryCodes });
      } catch {
        // Codes can be generated later from this screen.
      }
    } catch {
      toast.show({ message: "Incorrect code — try again.", variant: "error" });
      setEnrollCode("");
    } finally {
      setBusy(false);
    }
  };

  const doUnenroll = async () => {
    if (!verifiedFactor || busy) return;
    setBusy(true);
    try {
      // Server-side, step-up-gated removal (NOT supabase.auth.mfa.unenroll —
      // that would skip the fresh-MFA proof the web enforces).
      await api.auth.unenrollMfa();
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      toast.show({ message: "Two-factor authentication is off.", variant: "success" });
      void queryClient.invalidateQueries({ queryKey: queryKeys.mfaFactors });
    } catch (err) {
      if (err instanceof ApiError && err.code === "step_up_required") {
        setRetry(() => () => void doUnenroll());
        setStepUpOpen(true);
        return;
      }
      toast.show({ message: messageForError(err), variant: "error" });
    } finally {
      setBusy(false);
    }
  };

  const regenerateCodes = useCallback(async () => {
    try {
      const res = await api.auth.regenerateRecoveryCodes();
      setNewCodes(res.codes);
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      void queryClient.invalidateQueries({ queryKey: queryKeys.recoveryCodes });
    } catch (err) {
      if (err instanceof ApiError && err.code === "step_up_required") {
        setRetry(() => () => void regenerateCodes());
        setStepUpOpen(true);
        return;
      }
      toast.show({ message: messageForError(err), variant: "error" });
    }
  }, [toast]);

  const runRegenerate = async () => {
    const status = await ensureStepUp();
    if (status === "ok") {
      void regenerateCodes();
      return;
    }
    setRetry(() => () => void regenerateCodes());
    setStepUpOpen(true);
  };

  const copy = async (value: string, label: string) => {
    await Clipboard.setStringAsync(value);
    toast.show({ message: `${label} copied.`, variant: "success" });
  };

  return (
    <Screen keyboardAware>
      <Header title="Two-Factor Auth" />
      <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 40 }} keyboardShouldPersistTaps="handled">
        {factors.isLoading ? (
          <Card>
            <View className="flex-row items-center justify-between">
              <Skeleton width={140} height={18} borderRadius={6} />
              <Skeleton width={44} height={22} borderRadius={11} />
            </View>
            <View className="mt-2.5">
              <Skeleton width="100%" height={14} borderRadius={6} />
            </View>
            <View className="mt-1.5">
              <Skeleton width="80%" height={14} borderRadius={6} />
            </View>
            <View className="mt-4">
              <Skeleton width={160} height={40} borderRadius={10} />
            </View>
          </Card>
        ) : verifiedFactor ? (
          <Card>
            <View className="flex-row items-center justify-between">
              <Text className="font-sans text-base font-semibold text-foreground">
                Authenticator app
              </Text>
              <Badge label="On" variant="success" />
            </View>
            <Text className="mt-1 font-sans text-sm text-muted-foreground">
              You&apos;ll be asked for a 6-digit code when signing in and before sensitive actions.
            </Text>
            <Pressable
              accessibilityRole="button"
              onPress={() => setUnenrollOpen(true)}
              className="mt-2 active:opacity-70"
              style={{ minHeight: MIN_TOUCH_TARGET, justifyContent: "center" }}
            >
              <Text className="font-sans text-sm font-medium" style={{ color: colors.danger }}>
                Turn off two-factor authentication
              </Text>
            </Pressable>
          </Card>
        ) : enroll ? (
          <Card>
            <Text className="font-sans text-base font-semibold text-foreground">
              Set up your authenticator
            </Text>
            <Text className="mt-1 font-sans text-sm text-muted-foreground">
              1. Open your authenticator app (1Password, Google Authenticator, Authy…).
            </Text>
            <Pressable
              accessibilityRole="button"
              onPress={() => void Linking.openURL(enroll.uri).catch(() => copy(enroll.secret, "Setup key"))}
              className="mt-2 active:opacity-70"
              style={{ minHeight: MIN_TOUCH_TARGET, justifyContent: "center" }}
            >
              <Text className="font-sans text-sm font-semibold text-primary">
                Add to authenticator automatically →
              </Text>
            </Pressable>
            <Text className="mt-2 font-sans text-sm text-muted-foreground">
              …or enter this setup key manually:
            </Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Copy setup key"
              onPress={() => void copy(enroll.secret, "Setup key")}
              className="mt-1 rounded-xl border px-3 py-2.5 active:opacity-70"
              style={{ borderColor: colors.border, backgroundColor: colors.muted }}
            >
              <Text className="text-center font-mono text-sm text-foreground" selectable>
                {enroll.secret}
              </Text>
              <Text className="mt-1 text-center font-sans text-[10px] text-muted-foreground">
                tap to copy
              </Text>
            </Pressable>
            <Text className="mb-1 mt-4 font-sans text-sm font-medium text-foreground">
              2. Enter the 6-digit code it shows
            </Text>
            <Input
              value={enrollCode}
              onChangeText={(v) => setEnrollCode(v.replace(/\D/g, "").slice(0, 6))}
              keyboardType="number-pad"
              maxLength={6}
              placeholder="123456"
              style={{ textAlign: "center", fontSize: 24, letterSpacing: 8 }}
            />
            <View className="mt-4 gap-2">
              <Button onPress={() => void confirmEnroll()} loading={busy} disabled={enrollCode.length !== 6}>
                Turn on two-factor
              </Button>
              <Button variant="ghost" onPress={() => { setEnroll(null); setEnrollCode(""); }}>
                Cancel
              </Button>
            </View>
          </Card>
        ) : (
          <Card>
            <Text className="font-sans text-base font-semibold text-foreground">
              Authenticator app
            </Text>
            <Text className="mt-1 font-sans text-sm text-muted-foreground">
              Add a 6-digit code from an authenticator app to your sign-in. Strongly recommended —
              your budget knows a lot about you.
            </Text>
            <View className="mt-3">
              <Button onPress={() => void startEnroll()} loading={busy}>
                Set up two-factor authentication
              </Button>
            </View>
          </Card>
        )}

        {/* Recovery codes */}
        {verifiedFactor ? (
          <Card style={{ marginTop: 12 }}>
            <Text className="font-sans text-base font-semibold text-foreground">Recovery codes</Text>
            <Text className="mt-1 font-sans text-sm text-muted-foreground">
              {recovery.data
                ? `${recovery.data.unused} unused ${recovery.data.unused === 1 ? "code" : "codes"} left — each signs you in once if you lose your authenticator.`
                : "One-time sign-in codes for when you lose your authenticator."}
            </Text>
            {newCodes ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Copy recovery codes"
                onPress={() => void copy(newCodes.join("\n"), "Recovery codes")}
                className="mt-3 rounded-xl border px-3 py-3 active:opacity-70"
                style={{ borderColor: colors.border, backgroundColor: colors.muted }}
              >
                {newCodes.map((c) => (
                  <Text key={c} className="text-center font-mono text-sm text-foreground" selectable>
                    {c}
                  </Text>
                ))}
                <Text className="mt-2 text-center font-sans text-[10px] text-muted-foreground">
                  Save these somewhere safe — they won&apos;t be shown again. Tap to copy.
                </Text>
              </Pressable>
            ) : null}
            <View className="mt-3">
              <Button variant="secondary" onPress={() => void runRegenerate()}>
                {newCodes ? "Regenerate again" : "Regenerate recovery codes"}
              </Button>
            </View>
          </Card>
        ) : null}
      </ScrollView>

      <ActionSheet
        isOpen={unenrollOpen}
        onClose={() => setUnenrollOpen(false)}
        title="Turn off two-factor authentication? Your account loses its strongest protection."
        actions={[
          {
            label: "Turn Off",
            variant: "danger",
            onPress: () => {
              setUnenrollOpen(false);
              void doUnenroll();
            },
          },
        ]}
      />

      <StepUpSheet
        isOpen={stepUpOpen}
        onClose={() => setStepUpOpen(false)}
        actionLabel="regenerate your recovery codes"
        onVerified={() => {
          retry?.();
          setRetry(null);
        }}
      />
    </Screen>
  );
}
