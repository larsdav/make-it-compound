import { useState } from "react";
import { Text, View } from "react-native";
import { formatCurrency, parseCurrency } from "@compound/shared";
import { Input, type InputProps } from "./Input";

export interface CurrencyInputProps
  extends Omit<InputProps, "value" | "onChangeText" | "keyboardType" | "inputMode"> {
  /** Integer cents — the only unit the API speaks. */
  valueCents: number | null;
  onChangeCents: (cents: number | null) => void;
}

/**
 * Currency field: raw editable number while focused, "$X,XXX.XX" on blur.
 * Internally stores integer cents — never a formatted string. Always
 * `inputMode="decimal"` (never a web-style type="number").
 */
export function CurrencyInput({ valueCents, onChangeCents, onFocus, onBlur, ...rest }: CurrencyInputProps) {
  const [focused, setFocused] = useState(false);
  const [draft, setDraft] = useState("");

  const display = focused
    ? draft
    : valueCents === null
      ? ""
      : formatCurrency(valueCents).replace(/^\$/, "");

  return (
    <View className="w-full flex-row items-center">
      <Text className="mr-2 font-sans text-base font-semibold text-foreground">$</Text>
      <View className="flex-1">
        <Input
          {...rest}
          value={display}
          inputMode="decimal"
          keyboardType="decimal-pad"
          onChangeText={(text) => {
            setDraft(text);
            onChangeCents(parseCurrency(text));
          }}
          onFocus={(e) => {
            setFocused(true);
            setDraft(valueCents === null ? "" : String(valueCents / 100));
            onFocus?.(e);
          }}
          onBlur={(e) => {
            setFocused(false);
            onBlur?.(e);
          }}
        />
      </View>
    </View>
  );
}
