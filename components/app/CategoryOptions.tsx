"use client";

import PickerOptions from "@/components/app/PickerOptions";

interface Category {
  id: string;
  name: string;
  icon?: string | null;
}

/**
 * Renders <option>/<optgroup> children for a category <select> — the
 * category-flavored wrapper over PickerOptions (A-Z + "Recent" group,
 * tracked in localStorage and shared across every category dropdown).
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
  return (
    <PickerOptions
      items={categories}
      kind="categories"
      allLabel="All categories"
      optionClassName={optionClassName}
    />
  );
}
