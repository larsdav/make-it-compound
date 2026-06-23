import type { ElementType, ReactNode } from "react";

type Level = 1 | 2 | 3 | 4;

const LEVEL_STYLE: Record<Level, string> = {
  1: "text-3xl lg:text-4xl font-bold leading-tight",
  2: "text-2xl lg:text-3xl font-bold leading-tight",
  3: "text-xl font-bold leading-snug",
  4: "text-base font-semibold leading-snug",
};

interface HeadingProps {
  /** Visual + default semantic level (1 = page title … 4 = small subhead). */
  level?: Level;
  /** Override the rendered tag without changing the visual size (a11y order). */
  as?: ElementType;
  children: ReactNode;
  className?: string;
}

/**
 * Page / section heading on the brand type scale (Inter). Locks heading sizes
 * and weight so titles are consistent app-wide instead of ad-hoc
 * `text-2xl font-bold`. `level` sets size + tag; pass `as` to keep the heading
 * order correct without changing the look.
 *
 * @category Display
 */
export default function Heading({ level = 2, as, children, className = "" }: HeadingProps) {
  const Tag = (as ?? (`h${level}` as ElementType)) as ElementType;
  return (
    <Tag className={`text-brand-black dark:text-ink-50 ${LEVEL_STYLE[level]} ${className}`}>
      {children}
    </Tag>
  );
}
