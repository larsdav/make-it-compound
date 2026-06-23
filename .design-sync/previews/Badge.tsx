import { Badge } from "make-it-compound";

const row: React.CSSProperties = { display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" };

export function Variants() {
  return (
    <div style={row}>
      <Badge variant="green">On track</Badge>
      <Badge variant="gold">Premium</Badge>
      <Badge variant="default">Draft</Badge>
    </div>
  );
}

export function InContext() {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      <div style={row}>
        <span style={{ fontWeight: 600, color: "#11281F" }}>Groceries</span>
        <Badge variant="green">Under budget</Badge>
      </div>
      <div style={row}>
        <span style={{ fontWeight: 600, color: "#11281F" }}>Dining out</span>
        <Badge variant="default">3 transactions</Badge>
      </div>
    </div>
  );
}
