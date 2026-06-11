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
      <span className="text-xs font-semibold text-gray-500 dark:text-ink-50/65 uppercase tracking-wider">Year</span>
      <select
        value={current}
        onChange={(e) => go(parseInt(e.target.value, 10))}
        className="text-sm font-semibold border border-stone-200 dark:border-white/5 rounded-lg px-3 py-1.5 bg-white dark:bg-ink-750 text-brand-black dark:text-ink-50 focus:outline-none focus:ring-2 focus:ring-brand-green"
      >
        {years.map((y) => (
          <option key={y} value={y}>{y}</option>
        ))}
      </select>
    </label>
  );
}
