import { TextLink } from "make-it-compound";

export function Inline() {
  return (
    <p style={{ fontSize: 15, color: "#11281F", maxWidth: 420, margin: 0, lineHeight: 1.6 }}>
      Connect your bank to get started, or{" "}
      <TextLink href="/help">read how it works</TextLink>. By continuing you agree to our{" "}
      <TextLink href="/terms" external underline>Terms</TextLink>.
    </p>
  );
}

export function Action() {
  return (
    <div style={{ display: "flex", gap: 20 }}>
      <TextLink href="/app">Open dashboard →</TextLink>
      <TextLink href="/coach/settings">Finish your profile →</TextLink>
    </div>
  );
}
