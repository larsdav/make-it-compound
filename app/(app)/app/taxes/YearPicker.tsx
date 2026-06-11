"use client";

import { useRouter, useSearchParams, usePathname } from "next/navigation";

export default function YearPicker({ current, years }: { current: number; years: number[] }) {
  const router = useRouter();
  const pathname = usePathname();
  const sp = useSearchParams();

  function go(year: number) {
    const params = new URLSearchParams(sp.toString());
    params.set("year", String(year));
    router.push(`${pathname}?${params.toString()}`);
  }

  return (
    <label className="inline-flex items-center gap-2 shrink-0">
      <span className="text-xs font-semibold text-gray-500 dark:text-paper/70 uppercase tracking-wider">Year</span>
      <select
        value={current}
        onChange={(e) => go(parseInt(e.target.value, 10))}
        className="text-sm font-semibold border border-stone-200 dark:border-dark-200 rounded-lg px-3 py-1.5 bg-white dark:bg-dark-600 text-brand-black dark:text-paper focus:outline-none focus:ring-2 focus:ring-brand-green"
      >
        {years.map((y) => (
          <option key={y} value={y}>{y}</option>
        ))}
      </select>
    </label>
  );
}
