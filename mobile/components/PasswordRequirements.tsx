import { Text, View } from "react-native";
import { PASSWORD_RULES, checkPasswordRules } from "@compound/shared";
import { colors } from "@/constants/colors";

/**
 * Live password-requirements checklist — renders the shared policy rules
 * (@compound/shared utils/password) with a check per rule as the user
 * types. Mirrors web components/auth/PasswordRequirements.tsx; used
 * wherever a NEW password is entered (Settings → Security). Sign-in never
 * shows it.
 */
export function PasswordRequirements({ password }: { password: string }) {
  const results = checkPasswordRules(password);

  return (
    <View accessibilityLabel="Password requirements" className="mt-2">
      {PASSWORD_RULES.map(({ key, label }) => {
        const met = results[key];
        return (
          <View key={key} className="mt-1 flex-row items-center gap-2">
            <Text
              className="font-sans text-xs"
              // colors is theme-dynamic (getter-backed) — read inside render.
              style={{ color: met ? colors.success : colors.mutedForeground, width: 14 }}
            >
              {met ? "✓" : "•"}
            </Text>
            <Text
              className="font-sans text-xs"
              style={{ color: met ? colors.success : colors.mutedForeground }}
              accessibilityLabel={`${label}${met ? " — met" : " — not met"}`}
            >
              {label}
            </Text>
          </View>
        );
      })}
    </View>
  );
}
