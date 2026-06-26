"use client";

import { useRouter } from "next/navigation";

interface Props {
  months: { value: string; label: string }[];
  activeMonth: string;
}

export default function BudgetMonthPicker({ months, activeMonth }: Props) {
  const router = useRouter();

  // Prefetch adjacent months so navigation feels instant
  function prefetchAdjacent() {
    const idx = months.findIndex(m => m.value === activeMonth);
    if (idx > 0)                  router.prefetch(`/app/budget?month=${months[idx - 1]!.value}`);
    if (idx < months.length - 1)  router.prefetch(`/app/budget?month=${months[idx + 1]!.value}`);
  }

  return (
    <select
      aria-label="Budget month"
      value={activeMonth}
      onChange={(e) => router.replace(`/app/budget?month=${e.target.value}`)}
      onFocus={prefetchAdjacent}
      className="text-sm border border-stone-200 dark:border-white/5 rounded-xl px-3 py-2 bg-white dark:bg-ink-750 text-brand-black dark:text-ink-50 focus:outline-none focus:ring-2 focus:ring-brand-green"
    >
      {months.map(m => (
        <option key={m.value} value={m.value}>{m.label}</option>
      ))}
    </select>
  );
}
