import { useEffect, useRef, useState } from "react";
import { Text, TextInput, View } from "react-native";
import { useRouter } from "expo-router";
import * as Sentry from "@sentry/react-native";
import * as Haptics from "expo-haptics";
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withSequence,
  withTiming,
} from "react-native-reanimated";
import { supabase } from "../../lib/supabase";
import { Button, useToast } from "../../components/ui";
import { Screen, Header } from "../../components/layout";
import { colors } from "../../constants/colors";
import { useTheme } from "../../contexts/ThemeContext";

const CODE_LENGTH = 6;
const MAX_FAILURES = 5;
const LOCKOUT_S = 30;

export default function MfaScreen() {
  const router = useRouter();
  const toast = useToast();
  const { resolved } = useTheme();
  const inputs = useRef<(TextInput | null)[]>([]);
  const [digits, setDigits] = useState<string[]>(Array(CODE_LENGTH).fill(""));
  const [verifying, setVerifying] = useState(false);
  const [failures, setFailures] = useState(0);
  const [lockout, setLockout] = useState(0);
  const [showError, setShowError] = useState(false);

  const code = digits.join("");
  const complete = code.length === CODE_LENGTH && digits.every((d) => d !== "");
  const locked = lockout > 0;

  // Shake animation on a wrong code.
  const shakeX = useSharedValue(0);
  const shake = useAnimatedStyle(() => ({ transform: [{ translateX: shakeX.value }] }));
  const triggerShake = () => {
    shakeX.value = withSequence(
      withTiming(-8, { duration: 50 }),
      withTiming(8, { duration: 50 }),
      withTiming(-6, { duration: 50 }),
      withTiming(6, { duration: 50 }),
      withTiming(0, { duration: 50 }),
    );
  };

  // Lockout countdown.
  useEffect(() => {
    if (lockout <= 0) return;
    const t = setTimeout(() => setLockout((s) => s - 1), 1000);
    return () => clearTimeout(t);
  }, [lockout]);

  const setDigit = (index: number, value: string) => {
    // Paste support: a 6-char numeric paste into any cell fills all cells.
    const numeric = value.replace(/\D/g, "");
    if (numeric.length === CODE_LENGTH) {
      setDigits(numeric.split(""));
      inputs.current[CODE_LENGTH - 1]?.focus();
      return;
    }
    const next = [...digits];
    next[index] = numeric.slice(-1);
    setDigits(next);
    setShowError(false);
    if (numeric && index < CODE_LENGTH - 1) inputs.current[index + 1]?.focus();
  };

  const onKeyPress = (index: number, key: string) => {
    if (key === "Backspace" && !digits[index] && index > 0) {
      inputs.current[index - 1]?.focus();
      const next = [...digits];
      next[index - 1] = "";
      setDigits(next);
    }
  };

  const verify = async () => {
    if (!complete || verifying || locked) return;
    setVerifying(true);
    try {
      const { data: factorData, error: factorError } = await supabase.auth.mfa.listFactors();
      if (factorError) throw factorError;
      const totp = factorData.totp[0];
      if (!totp) {
        toast.show({ message: "No authenticator is set up for this account.", variant: "error" });
        router.replace("/(app)");
        return;
      }
      const { error } = await supabase.auth.mfa.challengeAndVerify({
        factorId: totp.id,
        code,
      });
      if (error) {
        const failed = failures + 1;
        setFailures(failed);
        setShowError(true);
        setDigits(Array(CODE_LENGTH).fill(""));
        inputs.current[0]?.focus();
        triggerShake();
        void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
        if (failed >= MAX_FAILURES) {
          setLockout(LOCKOUT_S);
          setFailures(0);
        }
        return;
      }
      router.replace("/(app)");
    } catch (err) {
      Sentry.captureException(err);
      toast.show({ message: "Couldn't verify your code. Try again.", variant: "error" });
    } finally {
      setVerifying(false);
    }
  };

  return (
    <Screen keyboardAware>
      <Header title="" />
      <View className="flex-1 px-6 pt-12">
        <Text className="mb-2 font-sans text-3xl font-bold text-foreground">
          Enter your 6-digit code
        </Text>
        <Text className="mb-8 font-sans text-base text-muted-foreground">
          Open your authenticator app and enter the code for Compound.
        </Text>

        <Animated.View style={shake} className="flex-row justify-between">
          {digits.map((digit, index) => (
            <TextInput
              key={index}
              ref={(el) => {
                inputs.current[index] = el;
              }}
              accessibilityLabel={`Digit ${index + 1} of ${CODE_LENGTH}`}
              value={digit}
              editable={!locked && !verifying}
              maxLength={CODE_LENGTH} // allow paste; setDigit trims to 1
              keyboardType="number-pad"
              keyboardAppearance={resolved}
              autoFocus={index === 0}
              onChangeText={(value) => setDigit(index, value)}
              onKeyPress={({ nativeEvent }) => onKeyPress(index, nativeEvent.key)}
              className="h-14 w-12 rounded-xl bg-surface text-center font-sans text-2xl font-semibold text-foreground"
              style={{
                borderWidth: 1.5,
                borderColor: showError ? colors.danger : digit ? colors.primary : colors.border,
                fontFamily: "Inter",
              }}
            />
          ))}
        </Animated.View>

        {showError ? (
          <Text accessibilityRole="alert" className="mt-3 font-sans text-sm text-danger">
            Incorrect code
          </Text>
        ) : null}
        {locked ? (
          <Text accessibilityRole="alert" className="mt-3 font-sans text-sm text-danger">
            Too many attempts — try again in {lockout}s
          </Text>
        ) : null}

        <View className="mt-8">
          <Button
            variant="primary"
            size="lg"
            disabled={!complete || locked}
            loading={verifying}
            onPress={() => void verify()}
          >
            Verify
          </Button>
        </View>
      </View>
    </Screen>
  );
}
