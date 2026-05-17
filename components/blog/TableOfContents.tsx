"use client";

import { useEffect, useState } from "react";

export interface TocEntry {
  id: string;
  text: string;
  level: 2 | 3;
}

export default function TableOfContents({ entries }: { entries: TocEntry[] }) {
  const [activeId, setActiveId] = useState<string>("");

  useEffect(() => {
    if (!entries.length) return;

    const observer = new IntersectionObserver(
      (obs) => {
        const visible = obs.filter((e) => e.isIntersecting);
        if (visible.length) setActiveId(visible[0]!.target.id);
      },
      { rootMargin: "0px 0px -60% 0px", threshold: 0 }
    );

    entries.forEach(({ id }) => {
      const el = document.getElementById(id);
      if (el) observer.observe(el);
    });

    return () => observer.disconnect();
  }, [entries]);

  if (!entries.length) return null;

  return (
    <div className="bg-white rounded-2xl p-6 shadow-sm">
      <p className="text-xs font-bold text-brand-black uppercase tracking-widest mb-4">
        On This Page
      </p>
      <nav>
        <ul className="space-y-2">
          {entries.map(({ id, text, level }) => (
            <li key={id} className={level === 3 ? "pl-3" : ""}>
              <a
                href={`#${id}`}
                className={`block text-sm leading-snug transition-colors ${
                  activeId === id
                    ? "text-brand-green font-semibold"
                    : "text-slate-500 hover:text-brand-green"
                }`}
                onClick={(e) => {
                  e.preventDefault();
                  document.getElementById(id)?.scrollIntoView({ behavior: "smooth" });
                  setActiveId(id);
                }}
              >
                {text}
              </a>
            </li>
          ))}
        </ul>
      </nav>
    </div>
  );
}
