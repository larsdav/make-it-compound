/**
 * 6-digit OTP entry. Consumes the email param from /sign-in, calls
 * supabase.auth.verifyOtp; the AuthProvider's onAuthStateChange flips
 * status to signed-in which the root RouteGuard observes and pushes
 * into (app).
 */

import { useState } from "react";
import { Keyboard, KeyboardAvoidingView, Platform, StyleSheet, Text, TextInput, View } from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import { Button } from "@/components/Button";
import { ScreenContainer } from "@/components/ScreenContainer";
import { colors } from "@/theme/colors";
import { typography } from "@/theme/typography";
import { fontFamily } from "@/theme/fonts";
import { supabase } from "@/auth/supabase";

export default function VerifyScreen() {
  const params = useLocalSearchParams<{ email?: string }>();
  const router = useRouter();
  const email = params.email ?? "";

  const [code,    setCode]    = useState("");
  const [loading, setLoading] = useState(false);
  const [error,   setError]   = useState<string | null>(null);

  // Supabase email OTP length is configurable (6–10). The default emailed
  // code can be 6 or 8 digits depending on the project's OTP_LENGTH setting,
  // so accept 6–8 rather than hard-requiring exactly 6.
  const MAX_OTP = 8;
  const normalised = code.replace(/[^0-9]/g, "").slice(0, MAX_OTP);
  const ready = normalised.length >= 6 && email.length > 0;

  async function onSubmit() {
    if (!ready || loading) return;
    setError(null);
    setLoading(true);
    Keyboard.dismiss();
    try {
      const { error } = await supabase.auth.verifyOtp({
        email,
        token: normalised,
        type:  "email",
      });
      if (error) {
        setError("That code didn't work. Check the latest email and try again.");
        return;
      }
      // RouteGuard handles navigation as soon as the session lands.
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
        <View style={{ alignItems: "center" }}>
          <View style={styles.iconCircle}>
            <Ionicons name="mail-open-outline" size={28} color={colors.brand.green} />
          </View>
          <Text style={[typography.h1, { color: colors.text.primary, marginTop: 16 }]}>Enter Your Code</Text>
          <Text style={[typography.body, { color: colors.text.secondary, marginTop: 6, textAlign: "center" }]}>
            We sent a 6-digit code to <Text style={typography.bodyEmphasised}>{email}</Text>.
          </Text>
        </View>

        <TextInput
          testID="verify-code"
          style={styles.codeInput}
          value={normalised}
          onChangeText={setCode}
          placeholder="••••••"
          placeholderTextColor={colors.text.muted}
          autoCapitalize="characters"
          autoCorrect={false}
          autoComplete="one-time-code"
          keyboardType="number-pad"
          maxLength={MAX_OTP}
          returnKeyType="done"
          onSubmitEditing={onSubmit}
        />

        {error ? (
          <Text style={[typography.caption, { color: colors.state.error }]} accessibilityRole="alert">
            {error}
          </Text>
        ) : null}

        <Button
          testID="verify-submit"
          label="Verify"
          loading={loading}
          disabled={!ready}
          onPress={onSubmit}
        />

        <Button label="Use a Different Email" variant="ghost" onPress={() => router.back()} />
      </KeyboardAvoidingView>
    </ScreenContainer>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, justifyContent: "center", gap: 20 },
  iconCircle: { width: 64, height: 64, borderRadius: 32, backgroundColor: colors.brand.greenLight, alignItems: "center", justifyContent: "center" },
  codeInput: {
    height:         64,
    paddingHorizontal: 16,
    borderRadius:   12,
    backgroundColor: colors.surface.card,
    borderWidth:    1,
    borderColor:    colors.surface.border,
    color:          colors.text.primary,
    fontSize:       28,
    fontFamily:     fontFamily.semibold,
    fontVariant:    ["tabular-nums"],
    textAlign:      "center",
    letterSpacing:  8,
  },
});
