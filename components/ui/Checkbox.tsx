import { forwardRef, useId } from "react";
import type { ComponentPropsWithoutRef, ReactNode } from "react";

interface CheckboxProps extends Omit<ComponentPropsWithoutRef<"input">, "type" | "id"> {
  /** Label rendered to the right of the box; click target spans the whole row. */
  label: ReactNode;
  /** Secondary line under the label. */
  description?: ReactNode;
  id?: string;
}

/**
 * Checkbox with an aligned label (and optional description). Uses the native
 * control tinted with `accent-brand-green`, matching the app's existing
 * checkbox styling, inside a full-row label so the whole line is clickable.
 *
 * @category Forms
 */
const Checkbox = forwardRef<HTMLInputElement, CheckboxProps>(function Checkbox(
  { label, description, id, className = "", ...props },
  ref,
) {
  const reactId = useId();
  const inputId = id ?? reactId;

  return (
    <label htmlFor={inputId} className="flex items-start gap-3 cursor-pointer">
      <input
        ref={ref}
        id={inputId}
        type="checkbox"
        className={`mt-0.5 h-4 w-4 shrink-0 accent-brand-green ${className}`}
        {...props}
      />
      <span className="flex flex-col">
        <span className="text-sm text-brand-black dark:text-ink-50 leading-snug">{label}</span>
        {description && (
          <span className="text-xs text-sage leading-relaxed mt-0.5">{description}</span>
        )}
      </span>
    </label>
  );
});

export default Checkbox;
