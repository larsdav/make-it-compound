import { Platform, Pressable, Text, View } from "react-native";
import DateTimePicker, { DateTimePickerAndroid } from "@react-native-community/datetimepicker";
import { formatDate } from "@compound/shared";
import { colors } from "../../constants/colors";
import { MIN_TOUCH_TARGET } from "../../constants/spacing";

export interface DateFieldProps {
  label?: string;
  value: Date;
  onChange: (date: Date) => void;
  maximumDate?: Date;
  minimumDate?: Date;
  accessibilityLabel?: string;
}

/**
 * Cross-platform date field. On Android, `<DateTimePicker>` mounts a one-shot
 * dialog (it renders nothing inline), so rendering it directly inside a sheet
 * pops the dialog on open and never again after dismissal — and two side by
 * side stack two dialogs. This wraps the imperative
 * `DateTimePickerAndroid.open()` behind a normal field row instead. iOS keeps
 * the native inline compact picker, which is self-contained.
 */
export function DateField({
  label,
  value,
  onChange,
  maximumDate,
  minimumDate,
  accessibilityLabel,
}: DateFieldProps) {
  if (Platform.OS === "ios") {
    return (
      <View className="w-full">
        {label ? (
          <Text className="mb-1 font-sans text-sm font-medium text-foreground">{label}</Text>
        ) : null}
        <View className="items-start">
          <DateTimePicker
            value={value}
            mode="date"
            display="compact"
            maximumDate={maximumDate}
            minimumDate={minimumDate}
            accentColor={colors.primary}
            onChange={(_e, d) => {
              if (d) onChange(d);
            }}
          />
        </View>
      </View>
    );
  }

  return (
    <View className="w-full">
      {label ? (
        <Text className="mb-1 font-sans text-sm font-medium text-foreground">{label}</Text>
      ) : null}
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={accessibilityLabel ?? label ?? "Pick a date"}
        onPress={() =>
          DateTimePickerAndroid.open({
            value,
            mode: "date",
            maximumDate,
            minimumDate,
            onChange: (event, d) => {
              if (event.type === "set" && d) onChange(d);
            },
          })
        }
        className="w-full flex-row items-center justify-between rounded-xl bg-surface px-4 active:opacity-70"
        style={{ minHeight: MIN_TOUCH_TARGET, borderWidth: 1, borderColor: colors.border }}
      >
        <Text className="font-sans text-base text-foreground">{formatDate(value)}</Text>
        <Text className="font-sans text-sm text-muted-foreground">📅</Text>
      </Pressable>
    </View>
  );
}
