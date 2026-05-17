"use client";

import dynamic from "next/dynamic";

const SpendingCharts = dynamic(() => import("./SpendingCharts"), {
  ssr: false,
  loading: () => (
    <div className="space-y-4">
      <div className="h-72 bg-stone-100 dark:bg-gray-800 rounded-2xl animate-pulse" />
      <div className="h-56 bg-stone-100 dark:bg-gray-800 rounded-2xl animate-pulse" />
    </div>
  ),
});

export default SpendingCharts;
