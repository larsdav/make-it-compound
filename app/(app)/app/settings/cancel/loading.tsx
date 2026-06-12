import { SettingsDetailSkeleton } from "@/components/skeletons";

export default function CancelSettingsLoading() {
  return <SettingsDetailSkeleton label="Loading cancellation details" titleWidth="w-44" cards={2} />;
}
