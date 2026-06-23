"use client";

import { useRouter, useSearchParams, usePathname } from "next/navigation";
import Select from "@/components/ui/Select";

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
      <Select
        value={current}
        onChange={(e) => go(parseInt(e.target.value, 10))}
        aria-label="Tax year"
      >
        {years.map((y) => (
          <option key={y} value={y}>{y}</option>
        ))}
      </Select>
    </label>
  );
}
