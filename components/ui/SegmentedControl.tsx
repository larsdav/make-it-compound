"use client";

import { useId } from "react";
import type { KeyboardEvent, ReactNode } from "react";

interface SegmentedOption<T extends string> {
  value: T;
  label: ReactNode;
  disabled?: boolean;
}

type Size = "sm" | "md";

const SIZE: Record<Size, string> = {
  sm: "px-2.5 py-1 text-xs",
  md: "px-3 py-1.5 text-xs",
};

interface SegmentedControlProps<T extends string> {
  options: SegmentedOption<T>[];
  value: T;
  onChange: (value: T) => void;
  /** Accessible name for the group — there's no visible `<label>`, so this is required. */
  label: string;
  size?: Size;
  className?: string;
}

/**
 * Shared segmented toggle — a small set of mutually-exclusive options
 * rendered as a pill-shaped button row. Generalizes the app's hand-rolled
 * range/group toggles (the analytics merchant-range toggle, the accounts
 * grouping toggle, the transactions all-months toggle) into one ARIA-correct
 * primitive: a `radiogroup` of `radio`s (this picks a value, it doesn't
 * switch visible tab panels) with roving tabindex and arrow-key navigation.
 *
 * @category Forms
 */
export default function SegmentedControl<T extends string>({
  options,
  value,
  onChange,
  label,
  size = "md",
  className = "",
}: SegmentedControlProps<T>) {
  const reactId = useId();
  const hasActive = options.some((o) => o.value === value);

  function focus(index: number) {
    const opt = options[index];
    if (opt) document.getElementById(`${reactId}-${opt.value}`)?.focus();
  }

  function onKeyDown(e: KeyboardEvent<HTMLButtonElement>, index: number) {
    const enabled = options.reduce<number[]>((acc, o, i) => { if (!o.disabled) acc.push(i); return acc; }, []);
    if (enabled.length === 0) return;
    const pos = enabled.indexOf(index);

    let nextPos: number | null = null;
    if (e.key === "ArrowRight" || e.key === "ArrowDown") nextPos = (pos + 1) % enabled.length;
    else if (e.key === "ArrowLeft" || e.key === "ArrowUp") nextPos = (pos - 1 + enabled.length) % enabled.length;
    else if (e.key === "Home") nextPos = 0;
    else if (e.key === "End") nextPos = enabled.length - 1;

    if (nextPos === null) return;
    const nextIndex = enabled[nextPos];
    if (nextIndex === undefined) return;
    const next = options[nextIndex];
    if (!next) return;

    e.preventDefault();
    onChange(next.value);
    focus(nextIndex);
  }

  return (
    <div
      role="radiogroup"
      aria-label={label}
      className={`inline-flex rounded-xl border border-stone-200 dark:border-white/5 bg-stone-50 dark:bg-ink-750 p-0.5 ${className}`}
    >
      {options.map((opt, i) => {
        const active = opt.value === value;
        // Roving tabindex: the checked option is the tab stop; if nothing
        // matches `value` (caller passed an out-of-list value), fall back to
        // the first enabled option so the group stays reachable.
        const tabbable = active || (!hasActive && i === options.findIndex((o) => !o.disabled));
        return (
          <button
            key={opt.value}
            id={`${reactId}-${opt.value}`}
            type="button"
            role="radio"
            aria-checked={active}
            tabIndex={tabbable ? 0 : -1}
            disabled={opt.disabled}
            onClick={() => !opt.disabled && onChange(opt.value)}
            onKeyDown={(e) => onKeyDown(e, i)}
            className={`${SIZE[size]} font-semibold rounded-lg transition-colors disabled:opacity-40 disabled:cursor-not-allowed ${
              active
                ? "bg-white dark:bg-ink-800 text-brand-black dark:text-ink-50 shadow-sm"
                : "text-gray-500 dark:text-ink-50/65 hover:text-brand-black dark:hover:text-ink-50"
            }`}
          >
            {opt.label}
          </button>
        );
      })}
    </div>
  );
}
