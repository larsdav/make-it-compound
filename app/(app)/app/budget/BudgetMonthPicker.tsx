"use client";

import { useRouter } from "next/navigation";

interface Props {
  months: { value: string; label: string }[];
  activeMonth: string;
}

export default function BudgetMonthPicker({ months, activeMonth }: Props) {
  const router = useRouter();
  return (
    <select
      value={activeMonth}
      onChange={(e) => router.push(`/app/budget?month=${e.target.value}`)}
      className="text-sm border border-stone-200 dark:border-gray-600 rounded-xl px-3 py-2 bg-white dark:bg-gray-800 text-brand-black dark:text-white focus:outline-none focus:ring-2 focus:ring-brand-green"
    >
      {months.map(m => (
        <option key={m.value} value={m.value}>{m.label}</option>
      ))}
    </select>
  );
}
