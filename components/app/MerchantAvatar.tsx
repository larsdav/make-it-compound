"use client";

import { brand } from "@/lib/brand";
import { useState } from "react";

interface Props {
  logoUrl: string | null;
  icon:    string;
  color:   string | null;
  /** Size variant. "xs" = 4×4 inline chip (bill-calendar day cells),
   *  "sm" = 9×9 (transaction rows), "md" = 11×11 (lists),
   *  "lg" = 14×14 (cards). Defaults to "sm". */
  size?: "xs" | "sm" | "md" | "lg";
}

// Radius is part of the size class — rounded-xl at 16px would render as a
// circle, so the xs chip steps down to rounded-md.
const SIZE_CLASSES: Record<NonNullable<Props["size"]>, string> = {
  xs: "w-4 h-4 text-[10px] rounded-md",
  sm: "w-9 h-9 text-base rounded-xl",
  md: "w-11 h-11 text-lg rounded-xl",
  lg: "w-14 h-14 text-2xl rounded-xl",
};

/**
 * Avatar for a transaction or recurring bill. Renders the merchant logo
 * when available; on load failure (expired Plaid CDN URL, offline image),
 * silently falls back to the category emoji on a tinted background — the
 * same UI that previously rendered unconditionally.
 *
 * Client component because the `onError` handler that drives the
 * fallback needs to run in the browser.
 */
export default function MerchantAvatar({ logoUrl, icon, color, size = "sm" }: Props) {
  const [broken, setBroken] = useState(false);
  const sizeCls = SIZE_CLASSES[size];

  // Defensive: the legacy domain-guess path (retired when Plaid Enrich went
  // live) stamped clearbit URLs into transactions.merchant_logo_url and
  // merchant_intelligence rows. Those hosts aren't in the CSP img-src
  // allowlist, so let them fall through to the emoji instead of throwing a
  // CSP error in the console. Stored rows are scrubbed via migration but
  // this guard keeps any stragglers quiet.
  const usable = logoUrl && !/(^|\.)clearbit\.com\//i.test(logoUrl);

  if (!usable || broken) {
    return (
      <div
        className={`${sizeCls} flex items-center justify-center shrink-0`}
        style={{ backgroundColor: color ? `${color}18` : brand.offwhite }}
        aria-hidden
      >
        {icon}
      </div>
    );
  }

  return (
    <div
      className={`${sizeCls} overflow-hidden shrink-0 bg-white dark:bg-ink-750 ring-1 ring-stone-100 dark:ring-white/15 flex items-center justify-center`}
      aria-hidden
    >
      {/* eslint-disable-next-line @next/next/no-img-element -- Plaid CDN; bypassing next/image avoids domain-allowlist churn */}
      <img
        src={logoUrl!}
        alt=""
        loading="lazy"
        decoding="async"
        className="w-full h-full object-contain"
        onError={() => setBroken(true)}
      />
    </div>
  );
}
