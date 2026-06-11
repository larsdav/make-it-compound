import { useRef, useState } from "react";
import { Keyboard, Text, TextInput, View } from "react-native";
import { useRouter } from "expo-router";
import * as Sentry from "@sentry/react-native";
import { emailSchema } from "@compound/shared";
import { supabase } from "../../lib/supabase";
import { Button, Input, useToast } from "../../components/ui";
import { Screen, Header } from "../../components/layout";

/** Where Supabase sends the magic link back to (deep link → verify screen). */
const REDIRECT_TO = "compound://auth/verify";

export default function LoginScreen() {
  const router = useRouter();
  const toast = useToast();
  const inputRef = useRef<TextInput>(null);
  const [email, setEmail] = useState("");
  const [sending, setSending] = useState(false);

  const emailValid = emailSchema.safeParse(email).success;

  const sendLink = async () => {
    if (!emailValid || sending) return;
    Keyboard.dismiss();
    setSending(true);
    try {
      // Mobile requests the magic link via supabase-js directly — there is
      // no /api magic-link route; web sign-in is a Server Action. Web wraps
      // this in a Turnstile check; mobile relies on app attestation instead.
      const { error } = await supabase.auth.signInWithOtp({
        email: emailSchema.parse(email),
        options: { emailRedirectTo: REDIRECT_TO },
      });
      if (error) throw error;
      router.replace({ pathname: "/(auth)/verify", params: { email } });
    } catch (err) {
      Sentry.captureException(err);
      toast.show({
        message: "We couldn't send your sign-in link. Check the address and try again.",
        variant: "error",
      });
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
          We&apos;ll email you a one-tap sign-in link and a 6-digit code.
        </Text>
        <Input
          ref={inputRef}
          label="Email address"
          autoFocus
          inputMode="email"
          keyboardType="email-address"
          autoCapitalize="none"
          autoCorrect={false}
          autoComplete="email"
          returnKeyType="send"
          value={email}
          onChangeText={setEmail}
          onSubmitEditing={() => void sendLink()}
        />
        <View className="mt-6">
          <Button
            variant="primary"
            size="lg"
            disabled={!emailValid}
            loading={sending}
            onPress={() => void sendLink()}
          >
            Send login link
          </Button>
        </View>
      </View>
    </Screen>
  );
}
