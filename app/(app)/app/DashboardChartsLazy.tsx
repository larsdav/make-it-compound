"use client";

import dynamic from "next/dynamic";

const DashboardCharts = dynamic(() => import("./DashboardCharts"), {
  ssr: false,
  loading: () => (
    <div className="h-64 bg-stone-100 dark:bg-gray-800 rounded-2xl animate-pulse" />
  ),
});

export default DashboardCharts;
