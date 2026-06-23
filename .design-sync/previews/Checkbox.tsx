import { Checkbox } from "make-it-compound";

const wrap: React.CSSProperties = { display: "flex", flexDirection: "column", gap: 16, maxWidth: 380 };

export function Default() {
  return (
    <div style={wrap}>
      <Checkbox label="Email me weekly spending recaps" defaultChecked />
      <Checkbox label="Notify me when I'm close to a budget limit" />
    </div>
  );
}

export function WithDescription() {
  return (
    <div style={wrap}>
      <Checkbox
        defaultChecked
        label="Round up my purchases"
        description="Spare change from each transaction moves into your savings goal."
      />
    </div>
  );
}
