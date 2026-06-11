"use client";

import { useEffect, useId, useRef, useState } from "react";
import Link from "next/link";

interface Props {
  /** One- to three-sentence answer to "what is this?". Rendered as the popover body. */
  children: React.ReactNode;
  /** Optional deep-link to a /help article for the full explanation. */
  learnMoreHref?: string;
  /** Screen-reader label for the trigger button. Defaults to "More info". */
  label?: string;
  /** Side the popover opens on. Defaults to "bottom". Use "top" near the bottom of the viewport. */
  side?: "top" | "bottom";
}

/**
 * Click-to-open "what is this?" popover. Designed for inline placement next
 * to jargon (safe-to-spend, rollover, APR, recurring detection, ...). Differs
 * from the hover-style `<Tooltip>` in `components/portal/Tooltip.tsx`:
 *   - Click-to-open so it works on mobile (hover isn't a thing on touch)
 *   - Supports rich content + an optional "Learn more" link
 *   - Closes on outside click + Escape
 *
 * Use sparingly â€” every (?) icon is visual noise. If the same explanation is
 * needed in three+ places, move the concept into an /help article and link
 * to it from each HelpHint.
 */
export default function HelpHint({ children, learnMoreHref, label = "More info", side = "bottom" }: Props) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const ref = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    if (!open) return;
    function onClick(e: MouseEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") setOpen(false);
    }
    document.addEventListener("mousedown", onClick);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onClick);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const popoverPos = side === "bottom"
    ? "top-7 left-1/2 -translate-x-1/2"
    : "bottom-7 left-1/2 -translate-x-1/2";

  return (
    <span ref={ref} className="relative inline-flex align-middle ml-1">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-controls={id}
        aria-label={label}
        className="group/hint inline-flex items-center justify-center w-6 h-6 -my-1 rounded-full transition-colors focus:outline-none focus:ring-2 focus:ring-brand-green focus:ring-offset-1 dark:focus:ring-offset-dark-700"
      >
        {/* Visible 16px circle inside a 24px hit target (WCAG 2.5.8). */}
        <span aria-hidden="true" className="inline-flex items-center justify-center w-4 h-4 rounded-full bg-stone-200 dark:bg-dark-500 text-gray-600 dark:text-paper/80 text-[10px] font-bold leading-none group-hover/hint:bg-stone-300 dark:group-hover/hint:bg-gray-600 transition-colors">
          ?
        </span>
      </button>
      {open && (
        <span
          id={id}
          role="tooltip"
          className={`absolute ${popoverPos} z-50 w-64 p-3 bg-gray-900 dark:bg-dark-600 text-white text-xs rounded-xl shadow-xl normal-case font-normal leading-relaxed`}
        >
          <span className="block">{children}</span>
          {learnMoreHref && (
            <Link
              href={learnMoreHref}
              className="block mt-2 text-brand-gold underline hover:text-amber-300"
              onClick={() => setOpen(false)}
            >
              Learn more â†’
            </Link>
          )}
        </span>
      )}
    </span>
  );
}
