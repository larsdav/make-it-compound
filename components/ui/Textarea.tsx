import { forwardRef, useId } from "react";
import type { ComponentPropsWithoutRef, ReactNode } from "react";

interface TextareaProps extends Omit<ComponentPropsWithoutRef<"textarea">, "id"> {
  /** Visible field label. */
  label?: string;
  /** Helper text shown below the field (hidden when `error` is set). */
  hint?: ReactNode;
  /** Error message; sets `aria-invalid` and swaps the hint for the error copy. */
  error?: ReactNode;
  id?: string;
}

/**
 * Multi-line text field — matches `<Input>` (surfaces, focus ring,
 * label/hint/error scaffolding). Defaults to 4 rows; override with `rows`.
 *
 * @category Forms
 */
const Textarea = forwardRef<HTMLTextAreaElement, TextareaProps>(function Textarea(
  { label, hint, error, id, rows = 4, className = "", ...props },
  ref,
) {
  const reactId = useId();
  const fieldId = id ?? reactId;
  const describedById = `${fieldId}-desc`;
  const invalid = Boolean(error);

  return (
    <div className="flex flex-col gap-1.5">
      {label && (
        <label htmlFor={fieldId} className="text-sm font-semibold text-brand-black dark:text-ink-50">
          {label}
        </label>
      )}
      <textarea
        ref={ref}
        id={fieldId}
        rows={rows}
        aria-invalid={invalid || undefined}
        aria-describedby={hint || error ? describedById : undefined}
        className={`w-full resize-y rounded-xl border bg-offwhite dark:bg-ink-700 px-3.5 py-2.5 text-sm text-brand-black dark:text-ink-50 placeholder:text-sage transition-colors focus:bg-white dark:focus:bg-ink-650 focus:outline-none focus:ring-2 focus:ring-brand-gold/40 ${
          invalid
            ? "border-danger focus:border-danger"
            : "border-stone-200 dark:border-white/10 focus:border-pine"
        } ${className}`}
        {...props}
      />
      {(hint || error) && (
        <p id={describedById} className={`text-xs ${invalid ? "text-danger" : "text-sage"}`}>
          {error ?? hint}
        </p>
      )}
    </div>
  );
});

export default Textarea;
