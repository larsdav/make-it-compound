"use client";

import { useState } from "react";

interface Props {
  logoUrl: string | null;
  icon:    string;
  color:   string | null;
  /** Size variant. "sm" = 9×9 (transaction rows), "md" = 11×11 (lists),
   *  "lg" = 14×14 (cards). Defaults to "sm". */
  size?: "sm" | "md" | "lg";
}

const SIZE_CLASSES: Record<NonNullable<Props["size"]>, string> = {
  sm: "w-9 h-9 text-base",
  md: "w-11 h-11 text-lg",
  lg: "w-14 h-14 text-2xl",
};

/**
 * Avatar for a transaction or recurring bill. Renders the merchant logo
 * when available; on load failure (broken Clearbit lookup, expired
 * Plaid CDN URL, offline image), silently falls back to the category
 * emoji on a tinted background — the same UI that previously rendered
 * unconditionally.
 *
 * Client component because the `onError` handler that drives the
 * fallback needs to run in the browser.
 */
export default function MerchantAvatar({ logoUrl, icon, color, size = "sm" }: Props) {
  const [broken, setBroken] = useState(false);
  const sizeCls = SIZE_CLASSES[size];

  if (!logoUrl || broken) {
    return (
      <div
        className={`${sizeCls} rounded-xl flex items-center justify-center shrink-0`}
        style={{ backgroundColor: color ? `${color}18` : "#f5f5f4" }}
        aria-hidden
      >
        {icon}
      </div>
    );
  }

  return (
    <div
      className={`${sizeCls} rounded-xl overflow-hidden shrink-0 bg-white dark:bg-gray-800 ring-1 ring-stone-100 dark:ring-gray-700 flex items-center justify-center`}
      aria-hidden
    >
      {/* eslint-disable-next-line @next/next/no-img-element -- Clearbit/Plaid CDN; bypassing next/image avoids domain-allowlist churn */}
      <img
        src={logoUrl}
        alt=""
        loading="lazy"
        decoding="async"
        className="w-full h-full object-contain"
        onError={() => setBroken(true)}
      />
    </div>
  );
}
