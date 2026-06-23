import { RadioGroup } from "make-it-compound";

const noop = () => {};

export function Default() {
  return (
    <div style={{ maxWidth: 460 }}>
      <RadioGroup
        name="plan"
        label="Choose your plan"
        value="annual"
        onChange={noop}
        options={[
          { value: "monthly", label: "Monthly", description: "$12/mo, cancel anytime." },
          { value: "annual", label: "Annual", description: "$120/yr — two months free." },
          { value: "household", label: "Household", description: "Add a partner at no extra cost." },
        ]}
      />
    </div>
  );
}

export function Simple() {
  return (
    <div style={{ maxWidth: 320 }}>
      <RadioGroup
        name="cadence"
        label="Coaching cadence"
        value="biweekly"
        onChange={noop}
        options={[
          { value: "weekly", label: "Weekly" },
          { value: "biweekly", label: "Every two weeks" },
          { value: "monthly", label: "Monthly" },
        ]}
      />
    </div>
  );
}
