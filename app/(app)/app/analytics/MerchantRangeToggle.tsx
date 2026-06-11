"use client";

import { useRouter, useSearchParams, usePathname } from "next/navigation";
import { useTransition } from "react";

const OPTIONS: Array<{ value: "month" | "90d" | "year"; label: string }> = [
  { value: "month", label: "This Month" },
  { value: "90d",   label: "90 Days" },
  { value: "year",  label: "This Year" },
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
      className="inline-flex rounded-lg border border-stone-200 dark:border-dark-200 bg-stone-50 dark:bg-dark-600 p-0.5"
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
                ? "bg-white dark:bg-dark-700 text-brand-black dark:text-paper shadow-sm"
                : "text-gray-500 dark:text-paper/70 hover:text-brand-black dark:hover:text-paper"
            } disabled:opacity-60`}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}
