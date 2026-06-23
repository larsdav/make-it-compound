import { Textarea } from "make-it-compound";

const wrap: React.CSSProperties = { display: "flex", flexDirection: "column", gap: 16, maxWidth: 420 };

export function Default() {
  return (
    <div style={wrap}>
      <Textarea
        label="Note for your coach"
        placeholder="What would you like to focus on this month?"
        defaultValue="Trying to cut dining-out spend and build my emergency fund to 3 months."
      />
    </div>
  );
}

export function WithError() {
  return (
    <div style={wrap}>
      <Textarea
        label="Reason for canceling"
        defaultValue=""
        error="Please tell us a little about why you're leaving."
      />
    </div>
  );
}
