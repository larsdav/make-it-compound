import { useEffect, useState } from "react";
import { Text, View } from "react-native";
import * as Haptics from "expo-haptics";
import { verifyStepUp } from "../lib/step-up";
import { BottomSheet, Button, Input, useToast } from "./ui";

export interface StepUpSheetProps {
  isOpen: boolean;
  onClose: () => void;
  /** Called after a successful verify+mint — re-run the gated action here. */
  onVerified: () => void;
  /** What the user is confirming, e.g. "delete your account". */
  actionLabel: string;
}

/**
 * Step-up confirmation sheet: collects a TOTP code, verifies it through
 * supabase-js, and mints the bearer step-up proof. The mobile mirror of
 * the web's /auth/mfa?reason=stepup bounce.
 */
export function StepUpSheet({ isOpen, onClose, onVerified, actionLabel }: StepUpSheetProps) {
  const toast = useToast();
  const [code, setCode] = useState("");
  const [verifying, setVerifying] = useState(false);
  const [error, setError] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    setCode("");
    setError(false);
  }, [isOpen]);

  const submit = async () => {
    if (code.length !== 6 || verifying) return;
    setVerifying(true);
    setError(false);
    try {
      await verifyStepUp(code);
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      onClose();
      onVerified();
    } catch {
      setError(true);
      setCode("");
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
      toast.show({ message: "Incorrect code — try again.", variant: "error" });
    } finally {
      setVerifying(false);
    }
  };

  return (
    <BottomSheet isOpen={isOpen} onClose={onClose} snapPoints={[0.45, 0.9]}>
      <View className="px-4">
        <Text className="mb-1 font-sans text-lg font-semibold text-foreground">
          Confirm it&apos;s you
        </Text>
        <Text className="mb-4 font-sans text-sm text-muted-foreground">
          To {actionLabel}, enter the 6-digit code from your authenticator app.
        </Text>
        <Input
          value={code}
          onChangeText={(v) => {
            setCode(v.replace(/\D/g, "").slice(0, 6));
            setError(false);
          }}
          keyboardType="number-pad"
          textContentType="oneTimeCode"
          autoComplete="one-time-code"
          maxLength={6}
          autoFocus
          returnKeyType="done"
          onSubmitEditing={() => void submit()}
          placeholder="123456"
          error={error ? "Incorrect code" : undefined}
          style={{ textAlign: "center", fontSize: 24, letterSpacing: 8 }}
        />
        <View className="mt-5 pb-6">
          <Button onPress={() => void submit()} loading={verifying} disabled={code.length !== 6}>
            Verify
          </Button>
        </View>
      </View>
    </BottomSheet>
  );
}
