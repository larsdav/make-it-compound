import { Alert } from "make-it-compound";

const wrap: React.CSSProperties = { display: "flex", flexDirection: "column", gap: 12, maxWidth: 460 };

export function Variants() {
  return (
    <div style={wrap}>
      <Alert variant="info" title="Heads up">
        Your next statement closes in 3 days.
      </Alert>
      <Alert variant="success" title="Saved">
        Your budget changes are live.
      </Alert>
      <Alert variant="warning" title="Close to your limit">
        You&apos;ve spent 92% of your Dining budget this month.
      </Alert>
      <Alert variant="danger" title="Couldn&apos;t connect your bank">
        Plaid returned an error. Reconnect to keep your balances current.
      </Alert>
    </div>
  );
}

export function Dismissible() {
  return (
    <div style={wrap}>
      <Alert variant="success" onDismiss={() => {}}>
        Transaction recategorized to Groceries.
      </Alert>
    </div>
  );
}
