"use client";

import { partitionByRecent, useRecentPicks, type RecentPickKind } from "@/lib/ui/category-sort";

interface PickerItem {
  id: string;
  name: string;
  icon?: string | null;
}

/**
 * Renders <option>/<optgroup> children for a picker <select> of any kind
 * (categories, envelopes, zero-based categories, custom buckets). Sorts the
 * full list A-Z and surfaces a "Recent" group at the top for whichever items
 * the user picked most recently (tracked per kind in localStorage via
 * useRecentPicks — shared across every dropdown of that kind).
 *
 * The caller still owns the surrounding <select> + the leading placeholder
 * option (e.g. "Pick an envelope…") so each surface can word that to taste,
 * and records picks via useRecentPicks(kind).record / recordRecentPick in
 * its onChange.
 */
export default function PickerOptions<T extends PickerItem>({
  items,
  kind,
  allLabel,
  optionClassName,
}: {
  items: T[];
  kind: RecentPickKind;
  /** Label of the non-recent optgroup, e.g. "All categories". */
  allLabel: string;
  optionClassName?: string;
}) {
  const { recentIds } = useRecentPicks(kind);
  const { recent, rest } = partitionByRecent(items, recentIds);

  const renderOption = (c: T) => (
    <option key={c.id} value={c.id} className={optionClassName}>
      {c.icon ? `${c.icon} ` : ""}{c.name}
    </option>
  );

  if (recent.length === 0) {
    return <>{rest.map(renderOption)}</>;
  }

  return (
    <>
      <optgroup label="Recent">{recent.map(renderOption)}</optgroup>
      <optgroup label={allLabel}>{rest.map(renderOption)}</optgroup>
    </>
  );
}
