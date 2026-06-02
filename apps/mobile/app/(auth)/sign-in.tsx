/**
 * Sign-in screen — email entry. Sends a Supabase OTP via signInWithOtp,
 * routes to /verify on success. Anti-enumeration: the same success
 * response is shown regardless of whether the email is registered, so
 * an attacker can't probe for accounts.
 */

import { useState } from "react";
import { Keyboard, KeyboardAvoidingView, Platform, StyleSheet, Text, TextInput, View } from "react-native";
import { useRouter } from "expo-router";
import { Button } from "@/components/Button";
import { BrandMark } from "@/components/BrandMark";
import { ScreenContainer } from "@/components/ScreenContainer";
import { colors } from "@/theme/colors";
import { typography } from "@/theme/typography";
import { fontFamily } from "@/theme/fonts";
import { supabase } from "@/auth/supabase";

export default function SignInScreen() {
  const router = useRouter();
  const [email,   setEmail]   = useState("");
  const [loading, setLoading] = useState(false);
  const [error,   setError]   = useState<string | null>(null);

  const normalised = email.trim().toLowerCase();
  const looksLikeEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalised);

  async function onSubmit() {
    if (!looksLikeEmail || loading) return;
    setError(null);
    setLoading(true);
    Keyboard.dismiss();
    try {
      const { error } = await supabase.auth.signInWithOtp({
        email: normalised,
        options: { shouldCreateUser: false },
      });
      if (error) {
        const msg = (error.message ?? "").toLowerCase();
        const isRateLimit =
          /for security purposes/.test(msg) || /rate limit/.test(msg) || error.status === 429;
        // Anti-enumeration: hide "user not found" behind the same success
        // path; only surface rate-limit errors explicitly.
        if (isRateLimit) {
          setError("Too many attempts. Please wait a few minutes and try again.");
          return;
        }
      }
      router.push({ pathname: "/(auth)/verify", params: { email: normalised } });
    } catch {
      setError("Something went wrong. Try again.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <ScreenContainer>
      <KeyboardAvoidingView
        behavior={Platform.OS === "ios" ? "padding" : undefined}
        style={styles.container}
      >
        <View style={styles.brand}>
          <BrandMark size={72} />
          <Text style={[typography.display, { color: colors.brand.green, marginTop: 16 }]}>Compound</Text>
          <Text style={[typography.body, { color: colors.text.secondary, marginTop: 6, textAlign: "center" }]}>
            Sign in with the email tied to your account.
          </Text>
        </View>

        <View style={styles.field}>
          <Text style={styles.label}>Email</Text>
          <TextInput
            testID="signin-email"
            style={styles.input}
            value={email}
            onChangeText={setEmail}
            placeholder="you@example.com"
            placeholderTextColor={colors.text.muted}
            autoCapitalize="none"
            autoCorrect={false}
            autoComplete="email"
            keyboardType="email-address"
            returnKeyType="done"
            onSubmitEditing={onSubmit}
            inputMode="email"
          />
        </View>

        {error ? (
          <Text style={[typography.caption, { color: colors.state.error }]} accessibilityRole="alert">
            {error}
          </Text>
        ) : null}

        <Button
          testID="signin-submit"
          label="Send code"
          loading={loading}
          disabled={!looksLikeEmail}
          onPress={onSubmit}
        />

        <Text style={[typography.caption, styles.hint]}>
          We&apos;ll email a 6-digit code. No password.
        </Text>
      </KeyboardAvoidingView>
    </ScreenContainer>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, justifyContent: "center", gap: 16 },
  brand:     { marginBottom: 32, alignItems: "center" },
  field:     { gap: 6 },
  label:     { ...typography.overline, color: colors.text.muted, marginLeft: 4 },
  input: {
    height:         56,
    paddingHorizontal: 16,
    borderRadius:   12,
    backgroundColor: colors.surface.card,
    borderWidth:    1,
    borderColor:    colors.surface.border,
    color:          colors.text.primary,
    fontSize:       16,
    fontFamily:     fontFamily.regular,
  },
  hint: { ...typography.caption, color: colors.text.muted, textAlign: "center", marginTop: 8 },
});
