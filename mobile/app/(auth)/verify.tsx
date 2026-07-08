import { useCallback, useEffect, useRef, useState } from "react";
import { Text, TextInput, View } from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import * as Linking from "expo-linking";
import * as Sentry from "@sentry/react-native";
import * as Haptics from "expo-haptics";
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withSequence,
  withTiming,
} from "react-native-reanimated";
import { supabase } from "../../lib/supabase";
import { Button, useToast } from "../../components/ui";
import { Screen, Header } from "../../components/layout";
import { Turnstile, turnstileEnabled, TURNSTILE_DEV_TOKEN } from "../../components/auth/Turnstile";
import { colors } from "../../constants/colors";
import { useTheme } from "../../contexts/ThemeContext";

const RESEND_COOLDOWN_S = 60;
const CODE_LENGTH = 6;

/**
 * "Check your email" + both ways in:
 * - Deep link: compound://auth/verify?token_hash=...&type=magiclink (tapped on
 *   this device) — verified via verifyOtp({ token_hash }).
 * - 6-digit code: the same email shows {{ .Token }} for when it's read on a
 *   different device (or an emulator) — verified via verifyOtp({ email, token }).
 * MFA-enrolled users continue to /(auth)/mfa.
 */
export default function VerifyScreen() {
  const router = useRouter();
  const toast = useToast();
  const { resolved } = useTheme();
  const { email } = useLocalSearchParams<{ email?: string }>();
  const [cooldown, setCooldown] = useState(RESEND_COOLDOWN_S);
  const [verifying, setVerifying] = useState(false);
  const handled = useRef(false);
  // Resending the magic link calls signInWithOtp, which Supabase's native
  // CAPTCHA gates — so the resend needs its own fresh token (the original
  // send's token is already spent). verifyOtp (the code/deep-link paths) is
  // NOT captcha-gated, so it needs no token.
  const [captchaToken, setCaptchaToken] = useState<string | null>(
    turnstileEnabled ? null : TURNSTILE_DEV_TOKEN,
  );
  // Bumped to force the widget to re-issue a token once a resend consumes the
  // current single-use one — without this the button stays disabled until
  // Turnstile auto-expires (~5 min), not when the 60s cooldown elapses.
  const [captchaReset, setCaptchaReset] = useState(0);

  const inputs = useRef<(TextInput | null)[]>([]);
  const [digits, setDigits] = useState<string[]>(Array(CODE_LENGTH).fill(""));
  const [codeError, setCodeError] = useState(false);
  const code = digits.join("");

  // Pulsing mail icon.
  const scale = useSharedValue(1);
  useEffect(() => {
    scale.value = withRepeat(
      withSequence(withTiming(1.12, { duration: 600 }), withTiming(1, { duration: 600 })),
      -1,
    );
  }, [scale]);
  const pulse = useAnimatedStyle(() => ({ transform: [{ scale: scale.value }] }));

  // Resend countdown.
  useEffect(() => {
    if (cooldown <= 0) return;
    const t = setTimeout(() => setCooldown((c) => c - 1), 1000);
    return () => clearTimeout(t);
  }, [cooldown]);

  /** Post-verification routing shared by both paths: TOTP challenge or app. */
  const completeSignIn = useCallback(async () => {
    const { data: aal } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
    if (aal?.nextLevel === "aal2" && aal.nextLevel !== aal.currentLevel) {
      router.replace("/(auth)/mfa");
    } else {
      router.replace("/(app)");
    }
  }, [router]);

  const handleUrl = useCallback(
    async (url: string) => {
      if (handled.current) return;
      const parsed = Linking.parse(url);
      const tokenHash = typeof parsed.queryParams?.["token_hash"] === "string"
        ? parsed.queryParams["token_hash"]
        : null;
      // Defense-in-depth: Supabase is the real validator, but drop an
      // obviously-malformed token_hash from a crafted deep link before calling
      // verifyOtp — magic-link hashes are opaque, URL-safe, bounded-length
      // tokens, so reject anything with whitespace/control chars/markup.
      if (!tokenHash || !/^[A-Za-z0-9._~+/=-]{20,512}$/.test(tokenHash)) return;
      handled.current = true;
      setVerifying(true);
      try {
        const { error } = await supabase.auth.verifyOtp({
          token_hash: tokenHash,
          type: "magiclink",
        });
        if (error) throw error;
        await completeSignIn();
      } catch (err) {
        handled.current = false;
        Sentry.captureException(err);
        toast.show({
          message: "That sign-in link is invalid or expired. Request a new one.",
          variant: "error",
        });
      } finally {
        setVerifying(false);
      }
    },
    [completeSignIn, toast],
  );

  // Cold start (app opened by the link) + warm start (already running).
  useEffect(() => {
    void Linking.getInitialURL().then((url) => {
      if (url) void handleUrl(url);
    });
    const sub = Linking.addEventListener("url", (event) => void handleUrl(event.url));
    return () => sub.remove();
  }, [handleUrl]);

  const verifyCode = useCallback(
    async (otp: string) => {
      if (handled.current || !email) return;
      handled.current = true;
      setVerifying(true);
      try {
        const { error } = await supabase.auth.verifyOtp({
          email,
          token: otp,
          type: "email",
        });
        if (error) {
          handled.current = false;
          setCodeError(true);
          setDigits(Array(CODE_LENGTH).fill(""));
          inputs.current[0]?.focus();
          void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
          return;
        }
        await completeSignIn();
      } catch (err) {
        handled.current = false;
        Sentry.captureException(err);
        toast.show({ message: "Couldn't verify your code. Try again.", variant: "error" });
      } finally {
        setVerifying(false);
      }
    },
    [completeSignIn, email, toast],
  );

  const setDigit = (index: number, value: string) => {
    // Paste support: a 6-char numeric paste into any cell fills all cells.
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
    const full = next.join("");
    if (full.length === CODE_LENGTH && next.every((d) => d !== "")) {
      void verifyCode(full);
    }
  };

  const onKeyPress = (index: number, key: string) => {
    if (key === "Backspace" && !digits[index] && index > 0) {
      inputs.current[index - 1]?.focus();
      const next = [...digits];
      next[index - 1] = "";
      setDigits(next);
    }
  };

  const resend = async () => {
    if (cooldown > 0 || !email || !captchaToken) return;
    setCooldown(RESEND_COOLDOWN_S);
    const captchaForSupabase =
      captchaToken && captchaToken !== TURNSTILE_DEV_TOKEN ? captchaToken : undefined;
    const { error } = await supabase.auth.signInWithOtp({
      email,
      options: { emailRedirectTo: "compound://auth/verify", captchaToken: captchaForSupabase },
    });
    // The token is single-use; clear it AND force the widget to re-issue a
    // fresh one (turnstile.reset) so the button re-enables when the 60s
    // cooldown elapses — not minutes later when Turnstile auto-expires.
    if (turnstileEnabled) {
      setCaptchaToken(null);
      setCaptchaReset((n) => n + 1);
    }
    if (error) {
      Sentry.captureException(error);
      toast.show({ message: "Couldn't resend the link. Try again in a minute.", variant: "error" });
    } else {
      toast.show({ message: "A new link is on its way.", variant: "success" });
    }
  };

  return (
    <Screen keyboardAware>
      <Header title="" />
      <View className="flex-1 items-center px-8 pt-12">
        <Animated.View style={pulse}>
          <Text className="text-6xl">✉️</Text>
        </Animated.View>
        <Text className="mt-6 text-center font-sans text-3xl font-bold text-foreground">
          Check your email
        </Text>
        <Text className="mt-3 text-center font-sans text-base text-muted-foreground">
          We sent a sign-in link and a 6-digit code to{"\n"}
          <Text className="font-semibold text-foreground">{email ?? "your inbox"}</Text>
        </Text>

        {email ? (
          <View className="mt-8 w-full">
            <Text className="mb-3 text-center font-sans text-sm text-muted-foreground">
              Enter the code from the email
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
                  maxLength={CODE_LENGTH} // allow paste; setDigit trims to 1
                  keyboardType="number-pad"
                  keyboardAppearance={resolved}
                  textContentType="oneTimeCode"
                  autoComplete="one-time-code"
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
              <Text accessibilityRole="alert" className="mt-3 text-center font-sans text-sm text-danger">
                That code is incorrect or expired
              </Text>
            ) : null}
          </View>
        ) : null}

        {verifying ? (
          <Text className="mt-6 font-sans text-sm text-muted-foreground">Signing you in…</Text>
        ) : null}
        {turnstileEnabled && (
          <View className="mt-8 w-full">
            <Turnstile
              resetSignal={captchaReset}
              onToken={setCaptchaToken}
              onExpire={() => setCaptchaToken(null)}
              onError={() => setCaptchaToken(null)}
            />
          </View>
        )}
        <View className="mt-10 w-full gap-3">
          <Button
            variant="secondary"
            size="md"
            disabled={cooldown > 0 || !captchaToken}
            onPress={() => void resend()}
          >
            {cooldown > 0 ? `Resend email (${cooldown}s)` : "Resend email"}
          </Button>
          <Button variant="ghost" size="md" onPress={() => router.replace("/(auth)/login")}>
            Use a different email
          </Button>
        </View>
      </View>
    </Screen>
  );
}
