// Synthetic design-system entry for the claude.ai/design converter.
// This Next.js app ships no component-library dist, so we barrel the reusable
// primitives into named exports the converter bundles into window.MakeItCompound.
// next/link + next/image resolve to local shims via .design-sync/tsconfig.build.json.
export { default as Button } from "@/components/ui/Button";
export { default as IconButton } from "@/components/ui/IconButton";
export { default as TextLink } from "@/components/ui/TextLink";
export { default as Badge } from "@/components/ui/Badge";
export { default as Card } from "@/components/ui/Card";
export { default as Avatar } from "@/components/ui/Avatar";
export { default as Accordion } from "@/components/ui/Accordion";
export { default as Heading } from "@/components/ui/Heading";
export { default as SectionHeading } from "@/components/ui/SectionHeading";
export { default as Stat } from "@/components/ui/Stat";
export { default as HelpHint } from "@/components/ui/HelpHint";
export { default as Alert } from "@/components/ui/Alert";
export { default as EmptyState } from "@/components/ui/EmptyState";
export { default as ProgressBar } from "@/components/ui/ProgressBar";

// Form controls.
export { default as Input } from "@/components/ui/Input";
export { default as MoneyInput } from "@/components/ui/MoneyInput";
export { default as Select } from "@/components/ui/Select";
export { default as Checkbox } from "@/components/ui/Checkbox";
export { default as Textarea } from "@/components/ui/Textarea";
export { default as Switch } from "@/components/ui/Switch";
export { default as RadioGroup } from "@/components/ui/RadioGroup";
export { default as RadioCards } from "@/components/ui/RadioCards";

// Overlays + controls + marketing (live outside components/ui).
export { default as Dialog } from "@/components/ui/Dialog";
export { default as Tooltip, InfoIcon } from "@/components/portal/Tooltip";
export { default as ThemeToggle } from "@/components/portal/ThemeToggle";
export { default as PageHero } from "@/components/layout/PageHero";

// Skeleton primitive set — the whole family is exported so the design agent can
// compose loading states; only `Skeleton` gets a dedicated card.
export {
  Skeleton,
  SkeletonText,
  SkeletonHeading,
  SkeletonAmount,
  SkeletonAvatar,
  SkeletonCard,
  SkeletonProgressBar,
  SkeletonBadge,
} from "@/components/ui/skeleton";
