import { Input } from "make-it-compound";

const wrap: React.CSSProperties = { display: "flex", flexDirection: "column", gap: 16, maxWidth: 360 };

export function Default() {
  return (
    <div style={wrap}>
      <Input label="Full name" placeholder="Dana Reyes" defaultValue="Dana Reyes" />
    </div>
  );
}

export function WithHint() {
  return (
    <div style={wrap}>
      <Input
        label="Monthly take-home pay"
        inputMode="decimal"
        placeholder="0.00"
        defaultValue="4,200.00"
        hint="After taxes and deductions — what actually lands in your account."
      />
    </div>
  );
}

export function WithError() {
  return (
    <div style={wrap}>
      <Input
        label="Email"
        type="email"
        defaultValue="dana@@example"
        error="Enter a valid email address."
      />
    </div>
  );
}

export function Disabled() {
  return (
    <div style={wrap}>
      <Input label="Account number" defaultValue="••••  ••••  4821" disabled />
    </div>
  );
}
