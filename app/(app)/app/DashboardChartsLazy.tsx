"use client";

import dynamic from "next/dynamic";
import { Skeleton } from "@/components/ui/skeleton";

const DashboardCharts = dynamic(() => import("./DashboardCharts"), {
  ssr: false,
  // Same h-64 as the rendered chart so nothing shifts when the bundle lands.
  loading: () => <Skeleton className="h-64 rounded-2xl" tone="subtle" />,
});

export default DashboardCharts;
