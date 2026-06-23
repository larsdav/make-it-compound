import { ThemeToggle } from "make-it-compound";

// Without a ThemeProvider the control falls back to "system" selected (its
// context default); the buttons are inert in the static preview.
export function Default() {
  return (
    <div style={{ display: "flex", gap: 16, alignItems: "center" }}>
      <ThemeToggle />
    </div>
  );
}

export function OnDarkSurface() {
  return (
    <div style={{ background: "#151F1B", padding: 20, borderRadius: 14, display: "inline-flex" }}>
      <div className="dark">
        <ThemeToggle />
      </div>
    </div>
  );
}
