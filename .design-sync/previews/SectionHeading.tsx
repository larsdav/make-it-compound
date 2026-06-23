import { SectionHeading } from "make-it-compound";

export function Centered() {
  return (
    <SectionHeading
      eyebrow="How it works"
      title="Every dollar, building on the last"
      subtitle="Connect your accounts, see where your money goes, and put the rest to work — automatically."
      goldAccent
    />
  );
}

export function LeftAligned() {
  return (
    <SectionHeading
      align="left"
      eyebrow="For coaches"
      title="Guide clients with confidence"
      subtitle="A shared view of budgets, goals, and progress — so every session starts with the full picture."
    />
  );
}

export function TitleOnly() {
  return <SectionHeading title="Frequently asked questions" />;
}
