"use client";

import { useRouter, useSearchParams, usePathname } from "next/navigation";
import { useTransition } from "react";
import SegmentedControl from "@/components/ui/SegmentedControl";

type MerchantRange = "month" | "90d" | "year";

const OPTIONS: Array<{ value: MerchantRange; label: string }> = [
  { value: "month", label: "This Month" },
  { value: "90d",   label: "90 Days" },
  { value: "year",  label: "This Year" },
];

export default function MerchantRangeToggle({ value }: { value: MerchantRange }) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const [isPending, startTransition] = useTransition();

  function select(next: MerchantRange) {
    if (next === value) return;
    const usp = new URLSearchParams(params);
    if (next === "month") usp.delete("merchants");
    else usp.set("merchants", next);
    startTransition(() => {
      router.push(`${pathname}?${usp.toString()}`, { scroll: false });
    });
  }

  return (
    <SegmentedControl<MerchantRange>
      label="Top merchants time range"
      size="sm"
      options={OPTIONS.map((o) => ({ ...o, disabled: isPending }))}
      value={value}
      onChange={select}
    />
  );
}
