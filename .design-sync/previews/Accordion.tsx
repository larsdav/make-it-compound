import { Accordion } from "make-it-compound";

const faqs = [
  {
    question: "Is my banking data secure?",
    answer:
      "Yes. We connect through Plaid using bank-grade encryption and never see or store your login credentials. Your data is encrypted at rest and in transit.",
  },
  {
    question: "What is “safe to spend”?",
    answer:
      "It’s what’s left after your bills, savings, and goals are accounted for — the amount you can spend freely without falling behind this month.",
  },
  {
    question: "Can I cancel anytime?",
    answer:
      "Absolutely. There are no contracts. Cancel from settings in two clicks and keep access through the end of your billing period.",
  },
];

export function FAQ() {
  return (
    <div style={{ maxWidth: 560 }}>
      <Accordion items={faqs} />
    </div>
  );
}
