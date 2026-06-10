import { useCallback, useEffect, useRef, useState } from "react";
import { Text, View } from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import * as Linking from "expo-linking";
import * as Sentry from "@sentry/react-native";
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

const RESEND_COOLDOWN_S = 60;

/**
 * "Check your email" + the deep-link landing pad. The magic link opens
 * compound://auth/verify?token_hash=...&type=magiclink — verified here via
 * verifyOtp. MFA-enrolled users continue to /(auth)/mfa.
 */
export default function VerifyScreen() {
  const router = useRouter();
  const toast = useToast();
  const { email } = useLocalSearchParams<{ email?: string }>();
  const [cooldown, setCooldown] = useState(RESEND_COOLDOWN_S);
  const [verifying, setVerifying] = useState(false);
  const handled = useRef(false);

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

  const handleUrl = useCallback(
    async (url: string) => {
      if (handled.current) return;
      const parsed = Linking.parse(url);
      const tokenHash = typeof parsed.queryParams?.["token_hash"] === "string"
        ? parsed.queryParams["token_hash"]
        : null;
      if (!tokenHash) return;
      handled.current = true;
      setVerifying(true);
      try {
        const { error } = await supabase.auth.verifyOtp({
          token_hash: tokenHash,
          type: "magiclink",
        });
        if (error) throw error;

        // MFA check: aal2 required but current level aal1 → TOTP challenge.
        const { data: aal } =
          await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
        if (aal?.nextLevel === "aal2" && aal.nextLevel !== aal.currentLevel) {
          router.replace("/(auth)/mfa");
        } else {
          router.replace("/(app)");
        }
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
    [router, toast],
  );

  // Cold start (app opened by the link) + warm start (already running).
  useEffect(() => {
    void Linking.getInitialURL().then((url) => {
      if (url) void handleUrl(url);
    });
    const sub = Linking.addEventListener("url", (event) => void handleUrl(event.url));
    return () => sub.remove();
  }, [handleUrl]);

  const resend = async () => {
    if (cooldown > 0 || !email) return;
    setCooldown(RESEND_COOLDOWN_S);
    const { error } = await supabase.auth.signInWithOtp({
      email,
      options: { emailRedirectTo: "compound://auth/verify" },
    });
    if (error) {
      Sentry.captureException(error);
      toast.show({ message: "Couldn't resend the link. Try again in a minute.", variant: "error" });
    } else {
      toast.show({ message: "A new link is on its way.", variant: "success" });
    }
  };

  return (
    <Screen>
      <Header title="" />
      <View className="flex-1 items-center px-8 pt-16">
        <Animated.View style={pulse}>
          <Text className="text-6xl">✉️</Text>
        </Animated.View>
        <Text className="mt-8 text-center font-sans text-3xl font-bold text-foreground">
          Check your email
        </Text>
        <Text className="mt-3 text-center font-sans text-base text-muted-foreground">
          We sent a sign-in link to{"\n"}
          <Text className="font-semibold text-foreground">{email ?? "your inbox"}</Text>
        </Text>
        {verifying ? (
          <Text className="mt-6 font-sans text-sm text-muted-foreground">Signing you in…</Text>
        ) : null}
        <View className="mt-10 w-full gap-3">
          <Button
            variant="secondary"
            size="md"
            disabled={cooldown > 0}
            onPress={() => void resend()}
          >
            {cooldown > 0 ? `Resend link (${cooldown}s)` : "Resend link"}
          </Button>
          <Button variant="ghost" size="md" onPress={() => router.replace("/(auth)/login")}>
            Use a different email
          </Button>
        </View>
      </View>
    </Screen>
  );
}
