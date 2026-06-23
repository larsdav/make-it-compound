import { EmptyState, Button, Card } from "make-it-compound";

function WalletIcon() {
  return (
    <svg fill="none" stroke="currentColor" viewBox="0 0 24 24">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M3 10h18M7 15h.01M3 7a2 2 0 012-2h14a2 2 0 012 2v10a2 2 0 01-2 2H5a2 2 0 01-2-2V7z" />
    </svg>
  );
}

export function WithAction() {
  return (
    <Card bordered className="max-w-md">
      <EmptyState
        icon={<WalletIcon />}
        title="No accounts connected yet"
        description="Link a bank to see your balances and transactions update automatically."
        action={<Button variant="primary" size="sm">Connect a bank</Button>}
      />
    </Card>
  );
}

export function Minimal() {
  return (
    <Card bordered className="max-w-md">
      <EmptyState title="No transactions this month" description="They'll show up here as they land." />
    </Card>
  );
}
