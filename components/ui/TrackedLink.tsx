"use client";

import Link from "next/link";
import type { ComponentPropsWithoutRef } from "react";
import { trackCtaClick } from "@/lib/analytics";

type Props = ComponentPropsWithoutRef<typeof Link>;

export default function TrackedLink({ href, onClick, ...props }: Props) {
  const hrefStr = typeof href === "string" ? href : href.pathname ?? "";
  return (
    <Link
      href={href}
      onClick={(e) => {
        trackCtaClick(hrefStr);
        if (typeof onClick === "function") onClick(e);
      }}
      {...props}
    />
  );
}
