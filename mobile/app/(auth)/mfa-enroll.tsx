import { useCallback, useEffect, useRef, useState } from "react";
import { Linking, Pressable, ScrollView, Text, TextInput, View } from "react-native";
import { useRouter } from "expo-router";
import * as Clipboard from "expo-clipboard";
import * as Haptics from "expo-haptics";
import * as Sentry from "@sentry/react-native";
import { supabase } from "@/lib/supabase";
import { api } from "@/lib/api";
import { messageForError } from "@/lib/errors/messages";
import { useAuthStore } from "@/stores/auth";
import { Screen, Header } from "@/components/layout";
import { Button, Card, Skeleton, useToast } from "@/components/ui";
import { colors } from "@/constants/colors";
import { useTheme } from "@/contexts/ThemeContext";
import { MIN_TOUCH_TARGET } from "@/constants/spacing";

interface EnrollState {
  factorId: string;
  secret: string;
  uri: string;
}

const CODE_LENGTH = 6;

/**
 * Mandatory TOTP enrollment — the mobile mirror of web's
 * `/auth/mfa/enroll` gate (`lib/auth/post-login.ts`: a signed-in user with no
 * factor cannot reach the app). The auth-layout routes a no-factor session
 * here; on success the session upgrades to aal2 and the layout lets the user
 * proceed (after they save recovery codes).
 *
 * Same-device first: the primary action deep-links the `otpauth://` URI
 * straight into the user's authenticator app (no QR to scan with the device
 * you're holding). A copyable setup key covers password-manager users.
 */
export default function MfaEnrollScreen() {
  const router = useRouter();
  const toast = useToast();
  const { resolved } = useTheme();
  const signOut = useAuthStore((s) => s.signOut);

  const [enroll, setEnroll] = useState<EnrollState | null>(null);
  const [starting, setStarting] = useState(true);
  const [digits, setDigits] = useState<string[]>(Array(CODE_LENGTH).fill(""));
  const inputs = useRef<(TextInput | null)[]>([]);
  const [verifying, setVerifying] = useState(false);
  const [codeError, setCodeError] = useState(false);
  const [recoveryCodes, setRecoveryCodes] = useState<string[] | null>(null);
  const [acknowledged, setAcknowledged] = useState(false);

  const code = digits.join("");

  /** Begin enrollment: clear any abandoned unverified factors first (a stale
   *  unverified factor makes `enroll()` throw "friendly name already exists"),
   *  then request a fresh TOTP secret. */
  const startEnroll = useCallback(async () => {
    setStarting(true);
    try {
      const { data: list } = await supabase.auth.mfa.listFactors();
      const stale = (list?.all ?? []).filter(
        (f) => f.factor_type === "totp" && f.status !== "verified",
      );
      for (const f of stale) {
        await supabase.auth.mfa.unenroll({ factorId: f.id }).catch(() => {});
      }
      const { data, error } = await supabase.auth.mfa.enroll({ factorType: "totp" });
      if (error) throw error;
      setEnroll({ factorId: data.id, secret: data.totp.secret, uri: data.totp.uri });
    } catch (err) {
      Sentry.captureException(err);
      toast.show({ message: messageForError(err), variant: "error" });
    } finally {
      setStarting(false);
    }
  }, [toast]);

  useEffect(() => {
    void startEnroll();
  }, [startEnroll]);

  const copy = async (value: string, label: string) => {
    await Clipboard.setStringAsync(value);
    toast.show({ message: `${label} copied.`, variant: "success" });
  };

  const setDigit = (index: number, value: string) => {
    const numeric = value.replace(/\D/g, "");
    let next: string[];
    if (numeric.length === CODE_LENGTH) {
      next = numeric.split("");
      inputs.current[CODE_LENGTH - 1]?.focus();
    } else {
      next = [...digits];
      next[index] = numeric.slice(-1);
      if (numeric && index < CODE_LENGTH - 1) inputs.current[index + 1]?.focus();
    }
    setDigits(next);
    setCodeError(false);
  };

  const onKeyPress = (index: number, key: string) => {
    if (key === "Backspace" && !digits[index] && index > 0) {
      inputs.current[index - 1]?.focus();
      const next = [...digits];
      next[index - 1] = "";
      setDigits(next);
    }
  };

  const confirmEnroll = async () => {
    if (!enroll || code.length !== CODE_LENGTH || verifying) return;
    setVerifying(true);
    try {
      const challenge = await supabase.auth.mfa.challenge({ factorId: enroll.factorId });
      if (challenge.error) throw challenge.error;
      const verify = await supabase.auth.mfa.verify({
        factorId: enroll.factorId,
        challengeId: challenge.data.id,
        code,
      });
      if (verify.error) {
        setCodeError(true);
        setDigits(Array(CODE_LENGTH).fill(""));
        inputs.current[0]?.focus();
        void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
        return;
      }
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      // Verify just satisfied step-up — issue the initial recovery codes now.
      try {
        const res = await api.auth.regenerateRecoveryCodes();
        setRecoveryCodes(res.codes);
      } catch (err) {
        // Codes can be generated later from Settings → Security; don't trap
        // the user if this single call fails after a successful enroll.
        Sentry.captureException(err);
        setRecoveryCodes([]);
      }
    } catch (err) {
      Sentry.captureException(err);
      toast.show({ message: "Couldn't verify that code. Try again.", variant: "error" });
    } finally {
      setVerifying(false);
    }
  };

  // ── Post-verify: recovery codes (must be saved before entering the app) ──
  if (recoveryCodes) {
    return (
      <Screen>
        <Header title="Save your recovery codes" />
        <ScrollView
          contentContainerStyle={{ paddingHorizontal: 24, paddingTop: 32, paddingBottom: 40 }}
        >
          <Text className="font-sans text-base text-muted-foreground">
            Two-factor authentication is on. 🎉 These one-time codes are your way back in if you
            ever lose your authenticator — each works once. Save them somewhere safe; they
            won&apos;t be shown again.
          </Text>
          {recoveryCodes.length > 0 ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Copy recovery codes"
              onPress={() => void copy(recoveryCodes.join("\n"), "Recovery codes")}
              className="mt-4 rounded-xl border px-3 py-4 active:opacity-70"
              style={{ borderColor: colors.border, backgroundColor: colors.muted }}
            >
              {recoveryCodes.map((c) => (
                <Text key={c} className="text-center font-mono text-base text-foreground" selectable>
                  {c}
                </Text>
              ))}
              <Text className="mt-3 text-center font-sans text-xs text-muted-foreground">
                Tap to copy all
              </Text>
            </Pressable>
          ) : (
            <Text className="mt-4 font-sans text-sm text-muted-foreground">
              We couldn&apos;t generate recovery codes right now — you can create them anytime from
              Settings → Security.
            </Text>
          )}

          {recoveryCodes.length > 0 ? (
            <Pressable
              accessibilityRole="checkbox"
              accessibilityState={{ checked: acknowledged }}
              onPress={() => setAcknowledged((v) => !v)}
              className="mt-5 flex-row items-center gap-3 active:opacity-70"
              style={{ minHeight: MIN_TOUCH_TARGET }}
            >
              <View
                className="items-center justify-center rounded-md"
                style={{
                  width: 24,
                  height: 24,
                  borderWidth: 2,
                  borderColor: acknowledged ? colors.primary : colors.border,
                  backgroundColor: acknowledged ? colors.primary : "transparent",
                }}
              >
                {acknowledged ? (
                  <Text style={{ color: colors.onPrimary, fontSize: 14, lineHeight: 16 }}>✓</Text>
                ) : null}
              </View>
              <Text className="flex-1 font-sans text-sm text-foreground">
                I&apos;ve saved my recovery codes somewhere safe
              </Text>
            </Pressable>
          ) : null}

          <View className="mt-6">
            <Button
              onPress={() => router.replace("/(app)")}
              disabled={recoveryCodes.length > 0 && !acknowledged}
            >
              Continue
            </Button>
          </View>
        </ScrollView>
      </Screen>
    );
  }

  // ── Enrollment setup ──
  return (
    <Screen keyboardAware>
      <Header title="Set up two-factor auth" />
      <ScrollView
        contentContainerStyle={{ paddingHorizontal: 24, paddingTop: 32, paddingBottom: 40 }}
        keyboardShouldPersistTaps="handled"
      >
        <Text className="font-sans text-base text-muted-foreground">
          Compound requires two-factor authentication — it protects the financial picture behind
          your account. It takes about a minute.
        </Text>

        {starting || !enroll ? (
          <View className="mt-4 gap-3">
            <Skeleton width="100%" height={48} borderRadius={12} />
            <Skeleton width="100%" height={64} borderRadius={12} />
          </View>
        ) : (
          <Card style={{ marginTop: 16 }}>
            <Text className="font-sans text-sm font-medium text-foreground">
              1. Add Compound to your authenticator app
            </Text>
            <Text className="mt-1 font-sans text-sm text-muted-foreground">
              Use 1Password, Google Authenticator, Authy, or your password manager.
            </Text>
            <Pressable
              accessibilityRole="button"
              onPress={() =>
                void Linking.openURL(enroll.uri).catch(() => copy(enroll.secret, "Setup key"))
              }
              className="mt-3 active:opacity-70"
              style={{ minHeight: MIN_TOUCH_TARGET, justifyContent: "center" }}
            >
              <Text className="font-sans text-base font-semibold text-primary">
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

            <Text className="mb-3 mt-5 font-sans text-sm font-medium text-foreground">
              2. Enter the 6-digit code it shows
            </Text>
            <View className="flex-row justify-between">
              {digits.map((digit, index) => (
                <TextInput
                  key={index}
                  ref={(el) => {
                    inputs.current[index] = el;
                  }}
                  accessibilityLabel={`Digit ${index + 1} of ${CODE_LENGTH}`}
                  value={digit}
                  editable={!verifying}
                  maxLength={CODE_LENGTH}
                  keyboardType="number-pad"
                  keyboardAppearance={resolved}
                  autoFocus={index === 0}
                  onChangeText={(value) => setDigit(index, value)}
                  onKeyPress={({ nativeEvent }) => onKeyPress(index, nativeEvent.key)}
                  className="h-14 w-12 rounded-xl bg-surface text-center font-sans text-2xl font-semibold text-foreground"
                  style={{
                    borderWidth: 1.5,
                    borderColor: codeError ? colors.danger : digit ? colors.primary : colors.border,
                    fontFamily: "Inter",
                  }}
                />
              ))}
            </View>
            {codeError ? (
              <Text accessibilityRole="alert" className="mt-3 font-sans text-sm text-danger">
                That code is incorrect or expired — try the current one.
              </Text>
            ) : null}

            <View className="mt-5">
              <Button
                onPress={() => void confirmEnroll()}
                loading={verifying}
                disabled={code.length !== CODE_LENGTH}
              >
                Turn on two-factor &amp; continue
              </Button>
            </View>
          </Card>
        )}

        <View className="mt-4">
          <Button variant="ghost" onPress={() => void signOut()}>
            Sign out
          </Button>
        </View>
      </ScrollView>
    </Screen>
  );
}
