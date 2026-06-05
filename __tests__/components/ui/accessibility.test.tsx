/**
 * Accessibility tests for shared UI components.
 * Uses jest-axe to catch WCAG violations at the component level.
 */
import React from "react";
import { render, act } from "@testing-library/react";
import { axe, toHaveNoViolations } from "jest-axe";
import Accordion from "@/components/ui/Accordion";
import Avatar from "@/components/ui/Avatar";
import Badge from "@/components/ui/Badge";
import Button from "@/components/ui/Button";
import Card from "@/components/ui/Card";
import HelpHint from "@/components/ui/HelpHint";
import SectionHeading from "@/components/ui/SectionHeading";

expect.extend(toHaveNoViolations);

// jest-axe runs async — give it a generous budget
const AXE_TIMEOUT = 10_000;

describe("Accordion", () => {
  it("has no axe violations", async () => {
    const items = [
      { question: "What is compounding?", answer: "Interest earning interest." },
      { question: "How do I start?", answer: "Open an account today." },
    ];
    const { container } = render(<Accordion items={items} />);
    const results = await axe(container);
    expect(results).toHaveNoViolations();
  }, AXE_TIMEOUT);

  it("has aria-expanded on the trigger button", () => {
    const { getAllByRole } = render(
      <Accordion items={[{ question: "Q?", answer: "A." }]} />
    );
    const btn = getAllByRole("button")[0]!;
    expect(btn).toHaveAttribute("aria-expanded");
  });

  it("links button to panel via aria-controls / id", () => {
    const { getAllByRole } = render(
      <Accordion items={[{ question: "Q?", answer: "A." }]} />
    );
    const btn = getAllByRole("button")[0]!;
    const panelId = btn.getAttribute("aria-controls");
    expect(panelId).toBeTruthy();
    expect(document.getElementById(panelId!)).not.toBeNull();
  });
});

describe("Avatar", () => {
  it("has no axe violations (initials fallback)", async () => {
    const { container } = render(<Avatar name="Jane Doe" />);
    const results = await axe(container);
    expect(results).toHaveNoViolations();
  }, AXE_TIMEOUT);

  it("initials fallback exposes the full name to screen readers", () => {
    const { getByRole } = render(<Avatar name="Jane Doe" />);
    expect(getByRole("img", { name: "Jane Doe" })).toBeInTheDocument();
  });

  it("initials text is aria-hidden", () => {
    const { container } = render(<Avatar name="Jane Doe" />);
    const initialsSpan = container.querySelector("[aria-hidden='true']");
    expect(initialsSpan).not.toBeNull();
    expect(initialsSpan!.textContent).toBe("JD");
  });
});

describe("Badge", () => {
  it("has no axe violations", async () => {
    const { container } = render(<Badge variant="gold">Pro</Badge>);
    const results = await axe(container);
    expect(results).toHaveNoViolations();
  }, AXE_TIMEOUT);
});

describe("Button", () => {
  it("has no axe violations (button mode)", async () => {
    const { container } = render(<Button onClick={() => {}}>Click me</Button>);
    const results = await axe(container);
    expect(results).toHaveNoViolations();
  }, AXE_TIMEOUT);

  it("has visible focus ring class", () => {
    const { getByRole } = render(<Button>Press</Button>);
    const btn = getByRole("button");
    expect(btn.className).toContain("focus-visible:ring-2");
  });

  it("passes through disabled attribute", () => {
    const { getByRole } = render(<Button disabled>Disabled</Button>);
    expect(getByRole("button")).toBeDisabled();
  });
});

describe("Card", () => {
  it("has no axe violations", async () => {
    const { container } = render(<Card>Content here</Card>);
    const results = await axe(container);
    expect(results).toHaveNoViolations();
  }, AXE_TIMEOUT);
});

describe("HelpHint", () => {
  it("has no axe violations (closed state)", async () => {
    const { container } = render(<HelpHint>What is safe-to-spend?</HelpHint>);
    const results = await axe(container);
    expect(results).toHaveNoViolations();
  }, AXE_TIMEOUT);

  it("trigger button has accessible label", () => {
    const { getByRole } = render(
      <HelpHint label="More info about budget">Explanation text</HelpHint>
    );
    expect(getByRole("button", { name: "More info about budget" })).toBeInTheDocument();
  });

  it("trigger has aria-expanded=false when closed", () => {
    const { getByRole } = render(<HelpHint>Text</HelpHint>);
    expect(getByRole("button")).toHaveAttribute("aria-expanded", "false");
  });

  it("shows tooltip and sets aria-expanded=true when clicked", async () => {
    const { getByRole } = render(<HelpHint>Explanation</HelpHint>);
    const btn = getByRole("button");
    await act(async () => { btn.click(); });
    expect(btn).toHaveAttribute("aria-expanded", "true");
    expect(getByRole("tooltip")).toBeInTheDocument();
  });
});

describe("SectionHeading", () => {
  it("has no axe violations", async () => {
    const { container } = render(
      <SectionHeading
        eyebrow="Why us"
        title="Built for the long run"
        subtitle="Compounding works. So does good software."
      />
    );
    const results = await axe(container);
    expect(results).toHaveNoViolations();
  }, AXE_TIMEOUT);

  it("renders an h2", () => {
    const { getByRole } = render(<SectionHeading title="Hello" />);
    expect(getByRole("heading", { level: 2, name: "Hello" })).toBeInTheDocument();
  });
});
