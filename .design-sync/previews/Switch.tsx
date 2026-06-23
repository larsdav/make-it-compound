import { Switch } from "make-it-compound";

const noop = () => {};
const wrap: React.CSSProperties = { display: "flex", flexDirection: "column", gap: 16, maxWidth: 420 };

export function WithLabels() {
  return (
    <div style={wrap}>
      <Switch
        checked
        onCheckedChange={noop}
        label="Weekly spending recap"
        description="A Monday-morning email summarizing last week."
      />
      <Switch
        checked={false}
        onCheckedChange={noop}
        label="Budget limit alerts"
        description="Push me when a category is close to its limit."
      />
    </div>
  );
}

export function BareStates() {
  return (
    <div style={{ display: "flex", gap: 16, alignItems: "center" }}>
      <Switch checked onCheckedChange={noop} />
      <Switch checked={false} onCheckedChange={noop} />
    </div>
  );
}
