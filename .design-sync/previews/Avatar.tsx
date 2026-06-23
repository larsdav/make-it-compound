import { Avatar } from "make-it-compound";

const row: React.CSSProperties = { display: "flex", gap: 14, alignItems: "center" };

export function Sizes() {
  return (
    <div style={row}>
      <Avatar name="Dana Reyes" size="sm" />
      <Avatar name="Dana Reyes" size="md" />
      <Avatar name="Dana Reyes" size="lg" />
    </div>
  );
}

export function Initials() {
  return (
    <div style={row}>
      <Avatar name="Priya Anand" />
      <Avatar name="Marcus Webb" />
      <Avatar name="Jo" />
    </div>
  );
}

export function WithImage() {
  // Data-URI source so the card renders fully offline in the headless check.
  const src =
    "data:image/svg+xml;utf8," +
    encodeURIComponent(
      "<svg xmlns='http://www.w3.org/2000/svg' width='64' height='64'><rect width='64' height='64' fill='#1C8A64'/><circle cx='32' cy='26' r='12' fill='#F2BD55'/><rect x='12' y='42' width='40' height='22' rx='11' fill='#F2BD55'/></svg>",
    );
  return (
    <div style={row}>
      <Avatar name="Coach Lee" src={src} size="lg" />
      <Avatar name="Coach Lee" src={src} size="md" />
    </div>
  );
}
