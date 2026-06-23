import { RadioCards } from "make-it-compound";

const noop = () => {};

export function Methods() {
  return (
    <div style={{ maxWidth: 520 }}>
      <RadioCards
        name="method"
        label="Choose a budgeting method"
        value="envelope"
        onChange={noop}
        options={[
          { value: "pyf", title: "Pay Yourself First", description: "Save first, spend the rest — the simplest start." },
          { value: "envelope", title: "Envelope", description: "Give every category a monthly envelope." },
          { value: "zero", title: "Zero-based", description: "Assign every dollar a job until you reach zero." },
        ]}
      />
    </div>
  );
}

export function TwoColumn() {
  return (
    <div style={{ maxWidth: 520 }}>
      <RadioCards
        name="plan"
        value="annual"
        columns={2}
        onChange={noop}
        options={[
          { value: "monthly", title: "Monthly", description: "$12 / mo" },
          { value: "annual", title: "Annual", description: "$120 / yr — 2 months free" },
        ]}
      />
    </div>
  );
}
