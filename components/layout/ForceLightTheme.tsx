"use client";

import { useEffect } from "react";

/**
 * Marketing (`(main)`) and auth (`(auth)`) pages are styled light-first and
 * mount no ThemeProvider/toggle. The root layout already omits the `dark` class
 * for these paths on a hard load, but the `<html>` element is shared across all
 * route groups — so a *soft* navigation from a dark `/app` leaves the `dark`
 * class that ThemeProvider stamped on `<html>` in place until a full reload.
 *
 * This guard strips it on mount so these zones always render light regardless of
 * how the user arrived. It renders nothing.
 */
export default function ForceLightTheme() {
  useEffect(() => {
    document.documentElement.classList.remove("dark");
  }, []);
  return null;
}
