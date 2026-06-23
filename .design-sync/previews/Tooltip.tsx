import { Tooltip, Button } from "make-it-compound";

// Tooltip is hover/focus-triggered and portals to the body: a static capture
// shows only the anchor (the bubble appears on interaction).
export function OnButton() {
  return (
    <div style={{ display: "flex", gap: 16, alignItems: "center" }}>
      <Tooltip content="Re-pull balances from your bank" side="top">
        <Button variant="secondary" size="sm">Refresh balance</Button>
      </Tooltip>
    </div>
  );
}

export function OnText() {
  return (
    <p style={{ fontSize: 15, color: "#11281F", margin: 0 }}>
      Your{" "}
      <Tooltip content="Income minus everything already committed this month." side="bottom">
        <span style={{ textDecoration: "underline dotted", cursor: "help" }}>safe-to-spend</span>
      </Tooltip>{" "}
      updates as transactions land.
    </p>
  );
}
