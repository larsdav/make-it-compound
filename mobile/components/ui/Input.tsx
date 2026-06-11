import { forwardRef, useState } from "react";
import { Text, TextInput, View, type TextInputProps } from "react-native";
import { colors } from "../../constants/colors";
import { useTheme } from "../../contexts/ThemeContext";
import { MIN_TOUCH_TARGET } from "../../constants/spacing";

export interface InputProps extends TextInputProps {
  label?: string;
  error?: string;
  hint?: string;
}

export const Input = forwardRef<TextInput, InputProps>(function Input(
  { label, error, hint, style, onFocus, onBlur, ...rest },
  ref,
) {
  const [focused, setFocused] = useState(false);
  const { resolved } = useTheme();

  const borderColor = error ? colors.danger : focused ? colors.primary : colors.border;

  return (
    <View className="w-full">
      {label ? (
        <Text className="mb-1 font-sans text-sm font-medium text-foreground">{label}</Text>
      ) : null}
      <TextInput
        ref={ref}
        className="w-full rounded-xl bg-surface px-4 font-sans text-base text-foreground"
        style={[{ minHeight: MIN_TOUCH_TARGET, borderWidth: 1, borderColor, fontFamily: "Inter" }, style]}
        placeholderTextColor={colors.mutedForeground}
        keyboardAppearance={resolved}
        onFocus={(e) => {
          setFocused(true);
          onFocus?.(e);
        }}
        onBlur={(e) => {
          setFocused(false);
          onBlur?.(e);
        }}
        {...rest}
      />
      {error ? (
        <Text accessibilityRole="alert" className="mt-1 font-sans text-sm text-danger">
          {error}
        </Text>
      ) : hint ? (
        <Text className="mt-1 font-sans text-sm text-muted-foreground">{hint}</Text>
      ) : null}
    </View>
  );
});
