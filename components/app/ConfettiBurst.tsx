"use client";

import { brand } from "@/lib/brand";
import { toast } from "sonner";

/**
 * Lightweight CSS particle burst — no chart/animation library needed.
 * Fires a shower of brand-colored squares/circles from center-screen and
 * shows a celebratory toast. Extracted from GoalsDebtsManager (2026-07-09,
 * Progress engagement surface) so any completion moment across the app can
 * reuse the same visual — behavior/markup unchanged from the original
 * inline implementation.
 */
export function celebrate(name: string) {
  // Lightweight CSS particle burst — no library needed.
  const colors = [brand.evergreen, brand.gold, brand.white, brand.mint];
  const count = 28;
  for (let i = 0; i < count; i++) {
    const el = document.createElement("span");
    const angle = Math.random() * 360;
    const dist  = 80 + Math.random() * 160;
    const size  = 6 + Math.random() * 8;
    Object.assign(el.style, {
      position: "fixed",
      left: "50%", top: "60%",
      width: `${size}px`, height: `${size}px`,
      borderRadius: Math.random() > 0.5 ? "50%" : "2px",
      background: colors[Math.floor(Math.random() * colors.length)],
      pointerEvents: "none",
      zIndex: "9999",
      transform: "translate(-50%,-50%)",
      animation: `mic-confetti 0.9s ease-out forwards`,
    });
    el.style.setProperty("--tx", `${Math.cos((angle * Math.PI) / 180) * dist}px`);
    el.style.setProperty("--ty", `${Math.sin((angle * Math.PI) / 180) * dist}px`);
    document.body.appendChild(el);
    setTimeout(() => el.remove(), 950);
  }

  // Inject keyframes once
  if (!document.getElementById("mic-confetti-style")) {
    const s = document.createElement("style");
    s.id = "mic-confetti-style";
    s.textContent = `@keyframes mic-confetti{0%{opacity:1;transform:translate(-50%,-50%)}100%{opacity:0;transform:translate(calc(-50% + var(--tx)),calc(-50% + var(--ty)))}}`;
    document.head.appendChild(s);
  }

  toast.success(`🎉 ${name} — complete!`, { description: "Amazing work reaching your goal!" });
}
