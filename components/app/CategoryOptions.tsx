"use client";

import { partitionByRecent, useRecentCategories } from "@/lib/ui/category-sort";

interface Category {
  id: string;
  name: string;
  icon?: string | null;
}

/**
 * Renders <option>/<optgroup> children for a category <select>. Sorts the
 * full list A-Z and surfaces a "Recent" group at the top for whichever
 * categories the user has picked most recently (tracked in localStorage
 * via useRecentCategories — shared across every dropdown in the app).
 *
 * The caller still owns the surrounding <select> + the leading
 * placeholder option (e.g. "Uncategorized") so each surface can word that
 * to taste.
 */
export default function CategoryOptions<T extends Category>({
  categories,
  optionClassName,
}: {
  categories: T[];
  optionClassName?: string;
}) {
  const { recentIds } = useRecentCategories();
  const { recent, rest } = partitionByRecent(categories, recentIds);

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
      <optgroup label="All categories">{rest.map(renderOption)}</optgroup>
    </>
  );
}
