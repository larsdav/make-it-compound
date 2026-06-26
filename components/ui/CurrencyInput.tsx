"use client";

import { forwardRef, useEffect, useId, useRef, useState } from "react";
import type { ReactNode } from "react";

// ── helpers ──────────────────────────────────────────────────────────────────

/** Strip everything except digits and the first decimal point. */
function cleanRaw(s: string): string {
  const [int = "", ...rest] = s.replace(/[^0-9.]/g, "").split(".");
  return rest.length ? `${int}.${rest.join("")}` : int;
}

/** Parse a dollar-string (may contain commas/$) into integer cents, or null. */
function parseToCents(s: string): number | null {
  const cleaned = cleanRaw(s);
  if (cleaned === "" || cleaned === ".") return null;
  const dollars = parseFloat(cleaned);
  if (!Number.isFinite(dollars)) return null;
  return Math.round(dollars * 100);
}

/** Format cents as a formatted dollar string like "4,500.00" (no leading $). */
function fmtCentsDisplay(cents: number): string {
  return new Intl.NumberFormat("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(cents / 100);
}

/** Format cents as a plain edit string like "4500.00" for while focused. */
function centsToEditStr(cents: number | null | undefined): string {
  if (cents == null) return "";
  return (cents / 100).toFixed(2);
}

// ── types ─────────────────────────────────────────────────────────────────────

export interface CurrencyInputProps {
  /** Controlled value in integer cents (null = empty). */
  valueCents: number | null;
  /** Emitted on every keystroke, in integer cents (null when cleared). */
  onChangeCents: (cents: number | null) => void;
  /** Visible field label. Omit only when an external `aria-label` is supplied. */
  label?: string;
  /** Helper text shown below the field (hidden when `error` is set). */
  hint?: ReactNode;
  /** Error message; sets `aria-invalid` and swaps the hint for the error copy. */
  error?: ReactNode;
  id?: string;
  name?: string;
  placeholder?: string;
  disabled?: boolean;
  required?: boolean;
  className?: string;
  /** Accessible name when there's no visible `label`. */
  "aria-label"?: string;
  /** Additional aria-describedby id to merge (e.g. an external hint paragraph). */
  "aria-describedby"?: string;
  autoComplete?: string;
}

/**
 * Currency field — integer **cents** end-to-end (the app's currency contract).
 *
 * - While **focused**: raw editable decimal string (e.g. "4500.00") — the user
 *   can freely type digits and a single dot.
 * - On **blur**: reformatted to "4,500.00" with thousands separator.
 * - Leading `$` is decorative (aria-hidden); `inputMode="decimal"` triggers a
 *   numeric keyboard on mobile.
 * - Parity with `mobile/components/ui/CurrencyInput.tsx`.
 *
 * Prefer this over `<MoneyInput>` for new call sites; both live in parallel so
 * the existing MoneyInput consumers don't need an immediate migration.
 *
 * @category Forms
 */
const CurrencyInput = forwardRef<HTMLInputElement, CurrencyInputProps>(
  function CurrencyInput(
    {
      valueCents,
      onChangeCents,
      label,
      hint,
      error,
      id,
      name,
      placeholder = "0.00",
      disabled,
      required,
      className = "",
      "aria-label": ariaLabel,
      "aria-describedby": externalDescribedBy,
      autoComplete = "off",
    },
    ref,
  ) {
    const reactId = useId();
    const inputId = id ?? reactId;
    const describedById = `${inputId}-desc`;
    const invalid = Boolean(error);
    const focused = useRef(false);

    // While focused: show a plain decimal string (no commas) for easy editing.
    // On blur:       show formatted "1,234.00" from the last-parsed cents value.
    const [display, setDisplay] = useState<string>(() => centsToEditStr(valueCents));

    // Re-sync the display when the value changes externally (not mid-edit).
    useEffect(() => {
      if (!focused.current) {
        const currentCents = parseToCents(display);
        if (currentCents !== valueCents) {
          setDisplay(valueCents == null ? "" : fmtCentsDisplay(valueCents));
        }
      }
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [valueCents]);

    const describedBys = [
      hint || error ? describedById : null,
      externalDescribedBy ?? null,
    ]
      .filter(Boolean)
      .join(" ") || undefined;

    return (
      <div className="flex flex-col gap-1.5">
        {label && (
          <label
            htmlFor={inputId}
            className="text-sm font-semibold text-brand-black dark:text-ink-50"
          >
            {label}
          </label>
        )}
        <div className="relative">
          <span
            aria-hidden="true"
            className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-sage"
          >
            $
          </span>
          <input
            ref={ref}
            id={inputId}
            name={name}
            type="text"
            inputMode="decimal"
            autoComplete={autoComplete}
            value={display}
            placeholder={placeholder}
            disabled={disabled}
            required={required}
            aria-label={!label ? ariaLabel : undefined}
            aria-invalid={invalid || undefined}
            aria-describedby={describedBys}
            onFocus={() => {
              focused.current = true;
              // Switch to plain decimal for editing
              setDisplay(centsToEditStr(valueCents));
            }}
            onBlur={() => {
              focused.current = false;
              // Reformat to thousands-separated on blur
              const cents = parseToCents(display);
              if (cents == null) {
                setDisplay("");
              } else {
                setDisplay(fmtCentsDisplay(cents));
              }
            }}
            onChange={(e) => {
              const raw = cleanRaw(e.target.value);
              setDisplay(raw);
              onChangeCents(parseToCents(raw));
            }}
            className={`w-full rounded-xl border bg-offwhite dark:bg-ink-700 pl-7 pr-3.5 py-2.5 text-sm tabular-nums text-brand-black dark:text-ink-50 placeholder:text-sage transition-colors focus:bg-white dark:focus:bg-ink-650 focus:outline-none focus:ring-2 focus:ring-brand-gold/40 ${
              invalid
                ? "border-danger focus:border-danger"
                : "border-stone-200 dark:border-white/10 focus:border-pine"
            } ${className}`}
          />
        </div>
        {(hint || error) && (
          <p
            id={describedById}
            className={`text-xs ${invalid ? "text-danger dark:text-danger-on-ink" : "text-sage"}`}
          >
            {error ?? hint}
          </p>
        )}
      </div>
    );
  },
);

export default CurrencyInput;
