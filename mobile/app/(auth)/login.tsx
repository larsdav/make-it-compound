import { useRef, useState } from "react";
import { Keyboard, Text, TextInput, View } from "react-native";
import { useRouter } from "expo-router";
import * as Sentry from "@sentry/react-native";
import { emailSchema } from "@compound/shared";
import { supabase } from "../../lib/supabase";
import { Button, Input, useToast } from "../../components/ui";
import { Screen, Header } from "../../components/layout";
import {
  Turnstile,
  turnstileEnabled,
  TURNSTILE_DEV_TOKEN,
  CAPTCHA_RETRY_MESSAGE,
  isSupabaseCaptchaError,
} from "../../components/auth/Turnstile";

/** Where Supabase sends the magic link back to (deep link → verify screen). */
const REDIRECT_TO = "compound://auth/verify";

export default function LoginScreen() {
  const router = useRouter();
  const toast = useToast();
  const inputRef = useRef<TextInput>(null);
  const [email, setEmail] = useState("");
  const [sending, setSending] = useState(false);
  // Optional password door (2026-06-12) — mirrors web /auth/password. Magic
  // link stays the default; a password is set in Settings → Security.
  const [mode, setMode] = useState<"link" | "password">("link");
  const [password, setPassword] = useState("");
  // Turnstile token forwarded to Supabase native CAPTCHA. Seed the "dev"
  // sentinel when no site key is configured (local dev) so sign-in isn't
  // blocked — mirrors the web forms. The button stays disabled until a token
  // is present when a challenge IS required.
  const [captchaToken, setCaptchaToken] = useState<string | null>(
    turnstileEnabled ? null : TURNSTILE_DEV_TOKEN,
  );
  // Bumped to force the widget to re-issue a token after Supabase rejects one.
  const [captchaReset, setCaptchaReset] = useState(0);

  const emailValid = emailSchema.safeParse(email).success;
  // Only forward a REAL token to Supabase — never the "dev" sentinel.
  const captchaForSupabase =
    captchaToken && captchaToken !== TURNSTILE_DEV_TOKEN ? captchaToken : undefined;

  const signInWithPassword = async () => {
    if (!emailValid || password.length === 0 || !captchaToken || sending) return;
    Keyboard.dismiss();
    setSending(true);
    try {
      const { error } = await supabase.auth.signInWithPassword({
        email: emailSchema.parse(email),
        password,
        options: { captchaToken: captchaForSupabase },
      });
      if (error) throw error;
      // Session is set. Route through the TOTP challenge if the account has
      // MFA enrolled — password sign-in must NOT bypass 2FA (mirrors the
      // verify screen's magic-link path).
      const { data: aal } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
      if (aal?.nextLevel === "aal2" && aal.nextLevel !== aal.currentLevel) {
        router.replace("/(auth)/mfa");
      } else {
        router.replace("/(app)");
      }
    } catch (err) {
      if (isSupabaseCaptchaError(err)) {
        // A captcha rejection is NOT a routine credential failure — a token was
        // sent but Supabase refused it (spent/expired token, or a misconfigured
        // site key/hostname). Surface it distinctly, report it, and reset the
        // widget so a fresh token replaces the spent one.
        Sentry.captureException(err);
        if (turnstileEnabled) {
          setCaptchaToken(null);
          setCaptchaReset((n) => n + 1);
        }
        toast.show({ message: CAPTCHA_RETRY_MESSAGE, variant: "error" });
      } else {
        // Same message for wrong-password and unknown-email (anti-enumeration);
        // not reported to Sentry — failed credentials are routine.
        toast.show({
          message: "That email and password don't match. Try again, or use an email link.",
          variant: "error",
        });
      }
    } finally {
      setSending(false);
    }
  };

  const sendLink = async () => {
    if (!emailValid || !captchaToken || sending) return;
    Keyboard.dismiss();
    setSending(true);
    try {
      // Mobile requests the magic link via supabase-js directly — there is no
      // /api magic-link route; web sign-in is a Server Action. The Turnstile
      // token is forwarded to Supabase's native CAPTCHA (see components/auth/
      // Turnstile.tsx) — the same protection the web form gets.
      const { error } = await supabase.auth.signInWithOtp({
        email: emailSchema.parse(email),
        options: { emailRedirectTo: REDIRECT_TO, captchaToken: captchaForSupabase },
      });
      if (error) throw error;
      router.replace({ pathname: "/(auth)/verify", params: { email } });
    } catch (err) {
      Sentry.captureException(err);
      if (isSupabaseCaptchaError(err)) {
        // Don't mask a captcha rejection as a bad address — surface it and
        // reset the widget so the next attempt gets a fresh token.
        if (turnstileEnabled) {
          setCaptchaToken(null);
          setCaptchaReset((n) => n + 1);
        }
        toast.show({ message: CAPTCHA_RETRY_MESSAGE, variant: "error" });
      } else {
        toast.show({
          message: "We couldn't send your sign-in link. Check the address and try again.",
          variant: "error",
        });
      }
    } finally {
      setSending(false);
    }
  };

  return (
    <Screen keyboardAware>
      <Header title="" />
      <View className="flex-1 px-6 pt-8">
        <Text className="mb-2 font-sans text-3xl font-bold text-foreground">
          Sign in to Compound
        </Text>
        <Text className="mb-8 font-sans text-base text-muted-foreground">
          {mode === "link"
            ? "We'll email you a one-tap sign-in link and a 6-digit code."
            : "Sign in with the password you set in Settings → Security."}
        </Text>
        <Input
          ref={inputRef}
          testID="login-email"
          label="Email address"
          autoFocus
          inputMode="email"
          keyboardType="email-address"
          autoCapitalize="none"
          autoCorrect={false}
          autoComplete="email"
          returnKeyType={mode === "link" ? "send" : "next"}
          value={email}
          onChangeText={setEmail}
          onSubmitEditing={() => { if (mode === "link") void sendLink(); }}
        />
        {mode === "password" && (
          <View className="mt-4">
            <Input
              testID="login-password"
              label="Password"
              secureTextEntry
              autoCapitalize="none"
              autoCorrect={false}
              autoComplete="current-password"
              returnKeyType="go"
              value={password}
              onChangeText={setPassword}
              onSubmitEditing={() => void signInWithPassword()}
            />
          </View>
        )}
        {turnstileEnabled && (
          <View className="mt-6">
            <Turnstile
              resetSignal={captchaReset}
              onToken={setCaptchaToken}
              onExpire={() => setCaptchaToken(null)}
              onError={() => {
                setCaptchaToken(null);
                toast.show({
                  message: "Couldn't load the verification challenge. Check your connection and try again.",
                  variant: "error",
                });
              }}
            />
          </View>
        )}
        <View className="mt-6">
          <Button
            variant="primary"
            size="lg"
            disabled={
              !captchaToken ||
              (mode === "link" ? !emailValid : !emailValid || password.length === 0)
            }
            loading={sending}
            onPress={() => (mode === "link" ? void sendLink() : void signInWithPassword())}
          >
            {mode === "link" ? "Send login link" : "Sign in"}
          </Button>
        </View>
        <View className="mt-4">
          <Button
            variant="ghost"
            onPress={() => setMode(mode === "link" ? "password" : "link")}
          >
            {mode === "link" ? "Use a password instead" : "Email me a link instead"}
          </Button>
        </View>
        {/* Passwords are opt-in and only exist AFTER a first magic-link sign-in
            (set in Settings → Security) — spell that out so a new user doesn't
            try to sign in with a password they were never able to create. */}
        <Text className="mt-3 font-sans text-xs text-muted-foreground text-center">
          {mode === "link"
            ? "New here? Sign in with an email link first — you can add a password later in Settings → Security."
            : "No password yet, or forgot it? Sign in with an email link, then set one in Settings → Security."}
        </Text>
      </View>
    </Screen>
  );
}
