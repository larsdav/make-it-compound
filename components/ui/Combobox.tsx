"use client";

import {
  forwardRef,
  useEffect,
  useId,
  useImperativeHandle,
  useRef,
  useState,
} from "react";
import type { KeyboardEvent, ReactNode } from "react";

export interface ComboboxOption {
  value: string;
  label: string;
}

export interface ComboboxProps {
  /** Controlled selected value. */
  value: string;
  /** Emitted when the user picks a new option. */
  onChange: (value: string) => void;
  options: ComboboxOption[];
  /** Visible field label. */
  label?: string;
  /** Helper text (hidden when `error` is set). */
  hint?: ReactNode;
  /** Error message; sets `aria-invalid`. */
  error?: ReactNode;
  placeholder?: string;
  disabled?: boolean;
  id?: string;
  /** Accessible name when no visible label is supplied. */
  "aria-label"?: string;
  className?: string;
}

/**
 * Accessible searchable single-select (combobox pattern).
 *
 * - Text input filters the options list by label substring (case-insensitive).
 * - Full keyboard navigation: ArrowUp/Down move highlight; Enter/Tab select;
 *   Escape closes without changing selection.
 * - ARIA: `role="combobox"` on the input, `role="listbox"` + `role="option"`
 *   on the popup; `aria-activedescendant` tracks the highlighted row.
 * - Zero new npm dependencies — pure React + brand-token Tailwind.
 * - Closes on outside click via `pointerdown` capture on the document.
 *
 * @category Forms
 */
const Combobox = forwardRef<HTMLInputElement, ComboboxProps>(function Combobox(
  {
    value,
    onChange,
    options,
    label,
    hint,
    error,
    placeholder = "Search…",
    disabled,
    id,
    "aria-label": ariaLabel,
    className = "",
  },
  ref,
) {
  const reactId = useId();
  const inputId = id ?? reactId;
  const listboxId = `${inputId}-listbox`;
  const describedById = `${inputId}-desc`;
  const invalid = Boolean(error);

  // The text the user is currently typing in the input.
  const [query, setQuery] = useState<string>("");
  // Whether the dropdown is open.
  const [open, setOpen] = useState(false);
  // Which option index is keyboard-highlighted (-1 = none).
  const [highlighted, setHighlighted] = useState(-1);

  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);

  // Expose the underlying input ref to the parent.
  useImperativeHandle(ref, () => inputRef.current!, []);

  // The label for the currently committed value (shown when not searching).
  const selectedLabel =
    options.find((o) => o.value === value)?.label ?? "";

  // Filtered options based on the current query.
  const filtered =
    query.trim() === ""
      ? options
      : options.filter((o) =>
          o.label.toLowerCase().includes(query.trim().toLowerCase()),
        );

  // When the dropdown opens, reset highlight to the currently selected option.
  useEffect(() => {
    if (open) {
      const idx = filtered.findIndex((o) => o.value === value);
      setHighlighted(idx >= 0 ? idx : 0);
    }
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  // Scroll the highlighted row into view inside the list.
  useEffect(() => {
    if (!open || highlighted < 0) return;
    const li = listRef.current?.children[highlighted] as HTMLElement | undefined;
    li?.scrollIntoView({ block: "nearest" });
  }, [highlighted, open]);

  // Close on outside pointer-down (capture phase so it fires before the
  // synthetic click that re-opens if the user clicks our own toggle).
  useEffect(() => {
    if (!open) return;
    function handleOutside(e: PointerEvent) {
      if (!containerRef.current?.contains(e.target as Node)) {
        setOpen(false);
        setQuery("");
      }
    }
    document.addEventListener("pointerdown", handleOutside, true);
    return () => document.removeEventListener("pointerdown", handleOutside, true);
  }, [open]);

  function openList() {
    if (disabled) return;
    setQuery("");
    setOpen(true);
  }

  function selectOption(opt: ComboboxOption) {
    onChange(opt.value);
    setOpen(false);
    setQuery("");
    inputRef.current?.blur();
  }

  function handleKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    switch (e.key) {
      case "ArrowDown":
        e.preventDefault();
        if (!open) { openList(); return; }
        setHighlighted((h) => Math.min(h + 1, filtered.length - 1));
        break;
      case "ArrowUp":
        e.preventDefault();
        setHighlighted((h) => Math.max(h - 1, 0));
        break;
      case "Enter":
        e.preventDefault();
        if (open && highlighted >= 0 && filtered[highlighted]) {
          selectOption(filtered[highlighted]);
        }
        break;
      case "Tab":
        if (open && highlighted >= 0 && filtered[highlighted]) {
          // Let Tab commit the highlighted option without stealing focus behavior.
          selectOption(filtered[highlighted]);
        }
        setOpen(false);
        setQuery("");
        break;
      case "Escape":
        e.preventDefault();
        setOpen(false);
        setQuery("");
        break;
    }
  }

  const highlightedOptionId =
    open && highlighted >= 0 && filtered[highlighted]
      ? `${listboxId}-opt-${highlighted}`
      : undefined;

  return (
    <div className="flex flex-col gap-1.5" ref={containerRef}>
      {label && (
        <label
          htmlFor={inputId}
          className="text-sm font-semibold text-brand-black dark:text-ink-50"
        >
          {label}
        </label>
      )}
      <div className="relative">
        {/* Text input — shows the filter query when open, the selected label otherwise */}
        <input
          ref={inputRef}
          id={inputId}
          type="text"
          role="combobox"
          autoComplete="off"
          autoCorrect="off"
          autoCapitalize="off"
          spellCheck={false}
          disabled={disabled}
          aria-label={!label ? ariaLabel : undefined}
          aria-expanded={open}
          aria-haspopup="listbox"
          aria-controls={listboxId}
          aria-activedescendant={highlightedOptionId}
          aria-invalid={invalid || undefined}
          aria-describedby={hint || error ? describedById : undefined}
          value={open ? query : selectedLabel}
          placeholder={open ? "Type to search…" : placeholder}
          onClick={openList}
          onFocus={openList}
          onChange={(e) => {
            setQuery(e.target.value);
            setHighlighted(0);
            if (!open) setOpen(true);
          }}
          onKeyDown={handleKeyDown}
          className={`w-full rounded-xl border bg-offwhite dark:bg-ink-700 px-3.5 py-2.5 pr-9 text-sm text-brand-black dark:text-ink-50 placeholder:text-sage transition-colors focus:bg-white dark:focus:bg-ink-650 focus:outline-none focus:ring-2 focus:ring-brand-gold/40 ${
            invalid
              ? "border-danger focus:border-danger"
              : "border-stone-200 dark:border-white/10 focus:border-pine"
          } ${disabled ? "cursor-not-allowed opacity-50" : "cursor-pointer"} ${className}`}
        />

        {/* Chevron toggle — clicking toggles open/close */}
        <button
          type="button"
          tabIndex={-1}
          aria-hidden="true"
          disabled={disabled}
          onClick={() => {
            if (open) {
              setOpen(false);
              setQuery("");
            } else {
              openList();
              inputRef.current?.focus();
            }
          }}
          className="pointer-events-auto absolute right-3 top-1/2 -translate-y-1/2 text-sage disabled:opacity-40"
        >
          <svg
            className={`h-4 w-4 transition-transform duration-150 ${open ? "rotate-180" : ""}`}
            fill="none"
            stroke="currentColor"
            viewBox="0 0 24 24"
          >
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth={2}
              d="M19 9l-7 7-7-7"
            />
          </svg>
        </button>

        {/* Dropdown listbox */}
        {open && (
          <ul
            id={listboxId}
            ref={listRef}
            role="listbox"
            aria-label={label ?? ariaLabel ?? "Options"}
            className="absolute z-50 mt-1 max-h-60 w-full overflow-auto rounded-xl border border-stone-200 dark:border-white/10 bg-white dark:bg-ink-700 shadow-lg py-1"
          >
            {filtered.length === 0 ? (
              <li className="px-3.5 py-2.5 text-sm text-sage select-none">
                No results
              </li>
            ) : (
              filtered.map((opt, idx) => {
                const isSelected = opt.value === value;
                const isHighlighted = idx === highlighted;
                return (
                  <li
                    key={opt.value}
                    id={`${listboxId}-opt-${idx}`}
                    role="option"
                    aria-selected={isSelected}
                    onPointerDown={(e) => {
                      // Prevent the input blur from firing before onClick.
                      e.preventDefault();
                    }}
                    onClick={() => selectOption(opt)}
                    className={`px-3.5 py-2.5 text-sm cursor-pointer select-none transition-colors ${
                      isHighlighted
                        ? "bg-brand-green/10 dark:bg-pine/20 text-brand-green dark:text-mint"
                        : isSelected
                          ? "text-brand-green dark:text-mint font-medium"
                          : "text-brand-black dark:text-ink-50 hover:bg-stone-50 dark:hover:bg-ink-750"
                    }`}
                  >
                    {opt.label}
                    {isSelected && (
                      <span className="ml-2 text-xs" aria-hidden="true">
                        ✓
                      </span>
                    )}
                  </li>
                );
              })
            )}
          </ul>
        )}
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
});

export default Combobox;
