import { Select } from "make-it-compound";

const wrap: React.CSSProperties = { display: "flex", flexDirection: "column", gap: 16, maxWidth: 360 };

export function Default() {
  return (
    <div style={wrap}>
      <Select label="Budget method" defaultValue="envelope">
        <option value="pyf">Pay Yourself First</option>
        <option value="envelope">Envelope</option>
        <option value="zero">Zero-based</option>
        <option value="503020">50 / 30 / 20</option>
      </Select>
    </div>
  );
}

export function WithError() {
  return (
    <div style={wrap}>
      <Select label="Category" defaultValue="" error="Pick a category to continue.">
        <option value="" disabled>Choose a category…</option>
        <option value="groceries">Groceries</option>
        <option value="dining">Dining out</option>
        <option value="transport">Transport</option>
      </Select>
    </div>
  );
}
