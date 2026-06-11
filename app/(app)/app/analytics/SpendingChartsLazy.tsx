"use client";

import dynamic from "next/dynamic";
import { Skeleton } from "@/components/ui/skeleton";

const SpendingCharts = dynamic(() => import("./SpendingCharts"), {
  ssr: false,
  // Same heights as the rendered charts so nothing shifts when the bundle lands.
  loading: () => (
    <div className="space-y-4">
      <Skeleton className="h-72 rounded-2xl" tone="subtle" />
      <Skeleton className="h-56 rounded-2xl" tone="subtle" />
    </div>
  ),
});

export default SpendingCharts;
