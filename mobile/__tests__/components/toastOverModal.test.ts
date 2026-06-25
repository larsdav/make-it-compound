/**
 * Regression guard: every native-<Modal>-based overlay must render a
 * <ToastOutlet /> inside its own modal window.
 *
 * A RN <Modal> paints in a separate native window on top of the app root, so a
 * toast rendered only by ToastProvider at the root is HIDDEN behind any open
 * sheet — the user sees nothing happen (the home-value "Get Estimate" bug,
 * 2026-06-25). The fix renders the shared toast inside each modal too. This
 * test fails on the pre-fix code (no ToastOutlet in the sheets) and on any new
 * modal overlay that forgets the outlet.
 *
 * It inspects source rather than rendering because the mobile suite is
 * node-only (React Native Testing Library is a post-launch item — see
 * vitest.config.ts). If/when component rendering lands, replace this with a
 * render-and-query assertion.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it, expect } from "vitest";

const UI_DIR = join(__dirname, "..", "..", "components", "ui");

/** Every component here renders a RN <Modal> and so must host a ToastOutlet. */
const MODAL_OVERLAYS = ["BottomSheet.tsx", "ActionSheet.tsx"];

describe("toast visibility over native modals", () => {
  for (const file of MODAL_OVERLAYS) {
    const src = readFileSync(join(UI_DIR, file), "utf8");

    it(`${file} actually renders a <Modal>`, () => {
      // Sanity check so the guard below stays meaningful if the file is
      // refactored away from RN Modal.
      expect(src).toMatch(/<Modal[\s>]/);
    });

    it(`${file} imports ToastOutlet`, () => {
      expect(src).toMatch(/import\s*\{[^}]*\bToastOutlet\b[^}]*\}\s*from\s*["']\.\/Toast["']/);
    });

    it(`${file} renders <ToastOutlet /> inside the modal`, () => {
      expect(src).toMatch(/<ToastOutlet\s*\/>/);
    });
  }

  it("Toast.tsx exports a reusable ToastOutlet", () => {
    const src = readFileSync(join(UI_DIR, "Toast.tsx"), "utf8");
    expect(src).toMatch(/export\s+function\s+ToastOutlet\s*\(/);
  });
});
