import type { ReactNode } from "react";
import { Text } from "react-native";

export interface SectionLabelProps {
  children: ReactNode;
  /** Tailwind top-margin override (e.g. "mt-2"). Default `mt-5` is the
   *  canonical spacing — only override for a section that immediately
   *  follows a screen header with no preceding content. */
  topClassName?: string;
}

/** Small uppercase eyebrow / section-list header, one canonical top margin. */
export function SectionLabel({ children, topClassName = "mt-5" }: SectionLabelProps) {
  return (
    <Text
      className={`mb-1 ${topClassName} px-4 font-sans text-xs font-semibold uppercase text-muted-foreground`}
    >
      {children}
    </Text>
  );
}
