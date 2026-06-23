import { PageHero } from "make-it-compound";

// Full-bleed marketing section — rendered in a single full-width card
// (cfg.overrides.PageHero.cardMode = "single").
export function Default() {
  return (
    <PageHero
      eyebrow="Make It Compound"
      headline="Every dollar, building on the last"
      subtitle="Connect your accounts, see where your money goes, and put the rest to work — automatically."
      ctas={[
        { label: "Start free trial", href: "/signup", variant: "primary" },
        { label: "See how it works", href: "/how-it-works", variant: "light" },
      ]}
    />
  );
}
