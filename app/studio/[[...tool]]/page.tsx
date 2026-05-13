"use client";

import dynamic from "next/dynamic";
import { notFound } from "next/navigation";

const Studio = dynamic(() => import("@/components/SanityStudio"), {
  ssr: false,
  loading: () => (
    <div className="flex items-center justify-center min-h-screen text-slate-400 text-sm">
      Loading Studio…
    </div>
  ),
});

export default function StudioPage() {
  if (process.env.NODE_ENV !== "development") {
    notFound();
  }

  return <Studio />;
}
