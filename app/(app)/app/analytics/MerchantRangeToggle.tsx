"use client";

import { useRouter, useSearchParams, usePathname } from "next/navigation";
import { useTransition } from "react";

const OPTIONS: Array<{ value: "month" | "90d" | "year"; label: string }> = [
  { value: "month", label: "This month" },
  { value: "90d",   label: "90 days" },
  { value: "year",  label: "This year" },
];

export default function MerchantRangeToggle({ value }: { value: "month" | "90d" | "year" }) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const [isPending, startTransition] = useTransition();

  function select(next: "month" | "90d" | "year") {
    if (next === value) return;
    const usp = new URLSearchParams(params);
    if (next === "month") usp.delete("merchants");
    else usp.set("merchants", next);
    startTransition(() => {
      router.push(`${pathname}?${usp.toString()}`, { scroll: false });
    });
  }

  return (
    <div
      role="tablist"
      aria-label="Top merchants time range"
      className="inline-flex rounded-lg border border-stone-200 dark:border-gray-700 bg-stone-50 dark:bg-gray-800 p-0.5"
    >
      {OPTIONS.map((o) => {
        const active = o.value === value;
        return (
          <button
            key={o.value}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => select(o.value)}
            disabled={isPending}
            className={`px-3 py-1 text-xs font-medium rounded-md transition-colors ${
              active
                ? "bg-white dark:bg-gray-900 text-brand-black dark:text-white shadow-sm"
                : "text-slate-500 dark:text-slate-400 hover:text-brand-black dark:hover:text-white"
            } disabled:opacity-60`}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}
