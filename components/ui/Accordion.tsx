"use client";

import { useState } from "react";

interface AccordionItem {
  question: string;
  answer: string;
}

interface AccordionProps {
  items: AccordionItem[];
}

function AccordionRow({
  question,
  answer,
  open,
  onToggle,
  index,
}: AccordionItem & { open: boolean; onToggle: () => void; index: number }) {
  const panelId = `accordion-panel-${index}`;
  const buttonId = `accordion-btn-${index}`;
  return (
    <div className="border-b border-stone-200 last:border-none">
      <button
        id={buttonId}
        onClick={onToggle}
        className="w-full flex items-center justify-between gap-6 py-5 text-left"
        aria-expanded={open}
        aria-controls={panelId}
      >
        <span className="font-semibold text-brand-black text-sm lg:text-base leading-snug">
          {question}
        </span>
        <span
          aria-hidden="true"
          className={`shrink-0 w-7 h-7 rounded-full border-2 border-brand-green text-brand-green flex items-center justify-center transition-transform duration-200 ${
            open ? "rotate-45" : ""
          }`}
        >
          <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M12 4v16m8-8H4" />
          </svg>
        </span>
      </button>
      <div
        id={panelId}
        role="region"
        aria-labelledby={buttonId}
        className={`overflow-hidden transition-all duration-200 ${
          open ? "max-h-96 pb-5" : "max-h-0"
        }`}
      >
        <p className="text-slate-600 leading-relaxed text-sm lg:text-base">{answer}</p>
      </div>
    </div>
  );
}

export default function Accordion({ items }: AccordionProps) {
  const [openIndex, setOpenIndex] = useState<number | null>(0);

  return (
    <div>
      {items.map((item, i) => (
        <AccordionRow
          key={item.question}
          {...item}
          index={i}
          open={openIndex === i}
          onToggle={() => setOpenIndex(openIndex === i ? null : i)}
        />
      ))}
    </div>
  );
}
