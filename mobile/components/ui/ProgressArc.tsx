import { View } from "react-native";
import Svg, { Circle } from "react-native-svg";
import { colors } from "../../constants/colors";
import type { ReactNode } from "react";

export interface ProgressArcProps {
  /** 0–100; values past 100 render a full ring. */
  percent: number;
  size?: number;
  strokeWidth?: number;
  /** Arc color — pass the BudgetProgressBar status color. */
  color?: string;
  /** Rendered centered inside the ring. */
  children?: ReactNode;
}

/**
 * Single-segment circular progress ring (react-native-svg — deliberately
 * not a chart library; victory-native v40+ needs Skia, which isn't in the
 * bundle). Used by the dashboard's monthly summary card.
 */
export function ProgressArc({
  percent,
  size = 120,
  strokeWidth = 10,
  color = colors.primary,
  children,
}: ProgressArcProps) {
  const radius = (size - strokeWidth) / 2;
  const circumference = 2 * Math.PI * radius;
  const clamped = Math.max(0, Math.min(100, percent));
  const dashOffset = circumference * (1 - clamped / 100);

  return (
    <View style={{ width: size, height: size }}>
      <Svg width={size} height={size}>
        <Circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          stroke={colors.muted}
          strokeWidth={strokeWidth}
          fill="none"
        />
        <Circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          stroke={color}
          strokeWidth={strokeWidth}
          fill="none"
          strokeLinecap="round"
          strokeDasharray={circumference}
          strokeDashoffset={dashOffset}
          // Start at 12 o'clock.
          transform={`rotate(-90 ${size / 2} ${size / 2})`}
        />
      </Svg>
      <View className="absolute inset-0 items-center justify-center">{children}</View>
    </View>
  );
}
