import { Button } from "make-it-compound";

const row: React.CSSProperties = { display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap" };

export function Primary() {
  return (
    <div style={row}>
      <Button variant="primary" size="md">Connect your bank</Button>
      <Button variant="primary" size="md" disabled>Connecting…</Button>
    </div>
  );
}

export function Solid() {
  return (
    <div style={row}>
      <Button variant="solid">Save changes</Button>
      <Button variant="solid" loading>Saving…</Button>
    </div>
  );
}

export function Secondary() {
  return (
    <div style={row}>
      <Button variant="secondary">View budget</Button>
      <Button variant="ghost">Skip for now</Button>
    </div>
  );
}

export function Sizes() {
  return (
    <div style={row}>
      <Button variant="primary" size="sm">Small</Button>
      <Button variant="primary" size="md">Medium</Button>
      <Button variant="primary" size="lg">Get started</Button>
    </div>
  );
}

export function OnDark() {
  return (
    <div style={{ ...row, background: "#0A3B2B", padding: 24, borderRadius: 16 }}>
      <Button variant="light">Start free trial</Button>
      <Button variant="ghost">Learn more</Button>
    </div>
  );
}

export function AsLink() {
  return (
    <div style={row}>
      <Button variant="primary" href="/app">Open dashboard →</Button>
    </div>
  );
}

export function Loading() {
  return (
    <div style={row}>
      <Button variant="primary" loading>Saving…</Button>
      <Button variant="secondary" loading>Connecting</Button>
    </div>
  );
}

export function FullWidth() {
  return (
    <div style={{ maxWidth: 320 }}>
      <Button variant="primary" fullWidth>Continue</Button>
    </div>
  );
}
