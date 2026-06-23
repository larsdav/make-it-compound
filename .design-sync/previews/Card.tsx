import { Card, Badge } from "make-it-compound";

export function Basic() {
  return (
    <Card className="p-6 max-w-sm">
      <h3 style={{ fontWeight: 700, fontSize: 18, color: "#11281F", margin: 0 }}>Emergency fund</h3>
      <p style={{ color: "#5B7567", fontSize: 14, marginTop: 6 }}>
        A cushion of three to six months of expenses, kept somewhere you can reach it fast.
      </p>
    </Card>
  );
}

export function Bordered() {
  // `bordered` = the app's standard hairline-border card (the most common style).
  return (
    <Card bordered className="p-6 max-w-sm">
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <span style={{ color: "#5B7567", fontSize: 13, fontWeight: 600 }}>Safe to spend</span>
        <Badge variant="green">On track</Badge>
      </div>
      <div style={{ fontSize: 32, fontWeight: 700, color: "#0E5A41", marginTop: 8 }}>$1,240</div>
      <p style={{ color: "#5B7567", fontSize: 13, marginTop: 4 }}>left for the next 11 days</p>
    </Card>
  );
}
