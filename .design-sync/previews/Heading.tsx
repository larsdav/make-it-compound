import { Heading } from "make-it-compound";

export function Scale() {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14, maxWidth: 520 }}>
      <Heading level={1}>Every dollar, building on the last</Heading>
      <Heading level={2}>This month&apos;s budget</Heading>
      <Heading level={3}>Recent transactions</Heading>
      <Heading level={4}>Linked accounts</Heading>
    </div>
  );
}
