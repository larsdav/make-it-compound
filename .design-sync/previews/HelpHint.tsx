import { HelpHint } from "make-it-compound";

// HelpHint is a click-to-open popover: statically it renders its inline "?"
// trigger next to the term it explains. The open popover is interaction-driven
// and doesn't appear in a static capture.
export function InlineWithLabel() {
  return (
    <p style={{ fontSize: 15, color: "#11281F", margin: 0 }}>
      Safe to spend
      <HelpHint learnMoreHref="/help/safe-to-spend">
        What’s left this month after bills, savings, and goals are set aside.
      </HelpHint>
    </p>
  );
}

export function NextToHeading() {
  return (
    <div style={{ display: "flex", alignItems: "center" }}>
      <span style={{ fontSize: 18, fontWeight: 700, color: "#11281F" }}>Rollover</span>
      <HelpHint>Unspent budget that carries into next month’s envelope.</HelpHint>
    </div>
  );
}
