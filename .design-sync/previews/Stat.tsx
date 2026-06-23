import { Stat, Card } from "make-it-compound";

export function Tones() {
  return (
    <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 16, maxWidth: 480 }}>
      <Stat label="Safe to spend" value="$1,240" tone="brand" hint="left for the next 11 days" />
      <Stat label="Net worth" value="$48,920" />
      <Stat label="Over budget" value="-$85" tone="danger" hint="Dining this month" />
      <Stat label="Savings rate" value="21%" tone="success" />
    </div>
  );
}

export function InCard() {
  return (
    <Card bordered className="p-6 max-w-xs">
      <Stat label="This month's spending" value="$3,415" size="lg" hint="vs $3,980 last month" />
    </Card>
  );
}
