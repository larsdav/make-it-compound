"use client";

import { useId } from "react";
import type { ReactNode } from "react";

interface SwitchProps {
  /** Controlled on/off state. */
  checked: boolean;
  /** Called with the next state when toggled. */
  onCheckedChange: (checked: boolean) => void;
  /** Label rendered beside the switch. */
  label?: ReactNode;
  /** Secondary line under the label. */
  description?: ReactNode;
  disabled?: boolean;
  id?: string;
  className?: string;
}

/**
 * On/off toggle switch (`role="switch"`). Mint/evergreen track when on, neutral
 * when off; dark-mode aware. Use for binary settings; for a labeled choice in a
 * form, prefer `<Checkbox>`.
 *
 * @category Forms
 */
export default function Switch({
  checked,
  onCheckedChange,
  label,
  description,
  disabled = false,
  id,
  className = "",
}: SwitchProps) {
  const reactId = useId();
  const switchId = id ?? reactId;
  const labelId = `${switchId}-label`;

  const toggle = (
    <button
      type="button"
      role="switch"
      id={switchId}
      aria-checked={checked}
      aria-labelledby={label ? labelId : undefined}
      disabled={disabled}
      onClick={() => onCheckedChange(!checked)}
      className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-gold/50 disabled:opacity-50 disabled:cursor-not-allowed ${
        checked ? "bg-brand-green dark:bg-pine-deep" : "bg-stone-300 dark:bg-ink-600"
      } ${label ? "" : className}`}
    >
      <span
        aria-hidden="true"
        className={`inline-block h-5 w-5 transform rounded-full bg-white shadow-sm transition-transform ${
          checked ? "translate-x-5" : "translate-x-0.5"
        }`}
      />
    </button>
  );

  if (!label) return toggle;

  return (
    <div className={`flex items-start gap-3 ${className}`}>
      {toggle}
      <label htmlFor={switchId} id={labelId} className="flex flex-col cursor-pointer">
        <span className="text-sm text-brand-black dark:text-ink-50 leading-snug">{label}</span>
        {description && (
          <span className="text-xs text-sage leading-relaxed mt-0.5">{description}</span>
        )}
      </label>
    </div>
  );
}
