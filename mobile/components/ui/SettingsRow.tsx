import type { ReactNode } from "react";
import { Pressable, Text, View } from "react-native";
import { colors } from "../../constants/colors";
import { MIN_TOUCH_TARGET } from "../../constants/spacing";
import { Skeleton } from "./Skeleton";
import { SectionLabel } from "./SectionLabel";

export interface SettingsRowProps {
  label: string;
  /** Right-aligned value text. `null` renders as "—"; `undefined` omits it
   *  (falls through to the chevron/external glyph, or nothing). */
  value?: string | null;
  /** Fully custom right-side content — takes precedence over value/loading/
   *  external/chevron. */
  right?: ReactNode;
  onPress?: () => void;
  danger?: boolean;
  /** Renders an external-link glyph instead of a chevron — for rows that
   *  open a browser tab rather than navigating in-app. */
  external?: boolean;
  loading?: boolean;
  /** Force-hide the auto chevron on an onPress row with no value/right/external. */
  chevron?: boolean;
  accessibilityLabel?: string;
}

/** Settings list row — label + value/chevron/external/right slot, ≥44pt. */
export function SettingsRow({
  label,
  value,
  right,
  onPress,
  danger = false,
  external = false,
  loading = false,
  chevron = true,
  accessibilityLabel,
}: SettingsRowProps) {
  return (
    <Pressable
      accessibilityRole={onPress ? "button" : undefined}
      accessibilityLabel={accessibilityLabel}
      onPress={onPress}
      disabled={!onPress}
      className={`flex-row items-center justify-between border-b border-border px-4 ${onPress ? "active:bg-muted" : ""}`}
      style={{ minHeight: MIN_TOUCH_TARGET + 6, backgroundColor: colors.surface }}
    >
      <Text
        className="flex-1 font-sans text-base"
        style={{ color: danger ? colors.danger : colors.foreground }}
        numberOfLines={1}
      >
        {label}
      </Text>
      {right !== undefined ? (
        right
      ) : loading ? (
        <Skeleton width={90} height={14} borderRadius={6} />
      ) : value !== undefined ? (
        <Text className="ml-4 font-sans text-sm text-muted-foreground" numberOfLines={1}>
          {value ?? "—"}
        </Text>
      ) : external ? (
        <Text className="font-sans text-base text-muted-foreground">↗</Text>
      ) : onPress && chevron ? (
        <Text className="font-sans text-lg text-muted-foreground">›</Text>
      ) : null}
    </Pressable>
  );
}

export interface SettingsSectionProps {
  title: string;
  children: ReactNode;
  /** Forwarded to SectionLabel's top-margin override. */
  topClassName?: string;
}

/** Section header + its rows, sharing SectionLabel's one canonical spacing. */
export function SettingsSection({ title, children, topClassName }: SettingsSectionProps) {
  return (
    <View>
      <SectionLabel topClassName={topClassName}>{title}</SectionLabel>
      {children}
    </View>
  );
}
