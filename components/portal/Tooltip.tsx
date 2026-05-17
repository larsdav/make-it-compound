"use client";

import { useState, useRef, useEffect, useCallback, useId } from "react";
import { createPortal } from "react-dom";

interface Props {
  content: string;
  children: React.ReactNode;
  side?: "top" | "bottom" | "left" | "right";
}

export default function Tooltip({ content, children, side = "top" }: Props) {
  const [visible, setVisible] = useState(false);
  const [coords, setCoords] = useState({ top: 0, left: 0 });
  const anchorRef = useRef<HTMLSpanElement>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [mounted] = useState(() => typeof document !== "undefined");
  const tooltipId = useId();
  useEffect(() => () => { if (timerRef.current) clearTimeout(timerRef.current); }, []);

  const computeCoords = useCallback(() => {
    if (!anchorRef.current) return;
    const r = anchorRef.current.getBoundingClientRect();
    const gap = 8;
    let top = 0, left = 0;
    // fixed positioning is viewport-relative — do NOT add scroll offsets
    if (side === "top")    { top = r.top    - gap; left = r.left + r.width / 2; }
    if (side === "bottom") { top = r.bottom + gap; left = r.left + r.width / 2; }
    if (side === "left")   { top = r.top + r.height / 2; left = r.left - gap; }
    if (side === "right")  { top = r.top + r.height / 2; left = r.right + gap; }
    setCoords({ top, left });
  }, [side]);

  function show() {
    computeCoords();
    timerRef.current = setTimeout(() => setVisible(true), 180);
  }
  function hide() {
    if (timerRef.current) clearTimeout(timerRef.current);
    setVisible(false);
  }

  const transformClass = {
    top:    "-translate-x-1/2 -translate-y-full",
    bottom: "-translate-x-1/2",
    left:   "-translate-x-full -translate-y-1/2",
    right:  "-translate-y-1/2",
  }[side];

  return (
    <span
      ref={anchorRef}
      className="relative inline-flex items-center"
      onMouseEnter={show}
      onMouseLeave={hide}
      onFocus={show}
      onBlur={hide}
      aria-describedby={visible ? tooltipId : undefined}
    >
      {children}
      {mounted && visible && createPortal(
        <span
          id={tooltipId}
          role="tooltip"
          style={{ top: coords.top, left: coords.left }}
          className={`pointer-events-none fixed z-[9999] w-max max-w-56 rounded-xl bg-gray-900 dark:bg-gray-700 px-3 py-2 text-xs text-white shadow-lg leading-relaxed ${transformClass}`}
        >
          {content}
        </span>,
        document.body
      )}
    </span>
  );
}

export function InfoIcon({ className = "" }: { className?: string }) {
  return (
    <svg className={`w-3.5 h-3.5 ${className}`} fill="none" stroke="currentColor" viewBox="0 0 24 24">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
    </svg>
  );
}
