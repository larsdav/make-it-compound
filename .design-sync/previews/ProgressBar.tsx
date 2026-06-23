import { ProgressBar } from "make-it-compound";

const row: React.CSSProperties = { display: "flex", flexDirection: "column", gap: 16, maxWidth: 360 };

export function Default() {
  return (
    <div style={row}>
      <ProgressBar value={35} aria-label="Groceries budget" />
      <ProgressBar value={82} aria-label="Dining budget" />
      <ProgressBar value={100} aria-label="Rent budget" />
    </div>
  );
}

export function DataColorAndHeights() {
  return (
    <div style={row}>
      <ProgressBar value={60} height="sm" fillStyle={{ backgroundColor: "#1C8A64" }} aria-label="Pine" />
      <ProgressBar value={45} fillStyle={{ backgroundColor: "#D9952B" }} aria-label="Gold category" />
    </div>
  );
}
