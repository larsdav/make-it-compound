import { MoneyInput } from "make-it-compound";

const noop = () => {};
const wrap: React.CSSProperties = { display: "flex", flexDirection: "column", gap: 16, maxWidth: 360 };

export function Default() {
  return (
    <div style={wrap}>
      <MoneyInput label="Monthly rent" valueCents={142500} onChangeCents={noop} />
    </div>
  );
}

export function EmptyAndError() {
  return (
    <div style={wrap}>
      <MoneyInput label="Savings goal" valueCents={null} onChangeCents={noop} />
      <MoneyInput
        label="Transfer amount"
        valueCents={5000}
        onChangeCents={noop}
        error="That's more than your available balance."
      />
    </div>
  );
}
