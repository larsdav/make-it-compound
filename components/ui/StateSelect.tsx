import type { ComponentProps } from "react";
import Select from "./Select";
import { US_STATES } from "@/lib/us-states";

/**
 * State picker for US address forms — a `<Select>` of the 50 states + DC that
 * stores the 2-letter code (the form re-joins it via `formatHomeValueAddress`).
 * A leading blank option keeps "not chosen" a valid state and means an
 * unrecognised stored value falls back to blank instead of silently selecting
 * the first state. Defaults `autoComplete="address-level1"` so the
 * browser/OS can fill it from a saved address; works controlled (`value` +
 * `onChange`) or uncontrolled (`name` + `defaultValue` + `form`).
 */
export default function StateSelect(props: Omit<ComponentProps<typeof Select>, "children">) {
  return (
    <Select autoComplete="address-level1" {...props}>
      <option value="">State</option>
      {US_STATES.map((s) => (
        <option key={s.code} value={s.code}>
          {s.name}
        </option>
      ))}
    </Select>
  );
}
