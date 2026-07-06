/**
 * Adaptive-layout constants — the single source of truth for large-screen
 * (tablet / unfolded-foldable) behavior. Always consume these via inline
 * `style`, never duplicate the numbers as NativeWind arbitrary-value classes,
 * so there is exactly one definition site.
 */

/** Android's large-screen threshold (dp): a surface whose smallest dimension
 *  is at or above this is a tablet/unfolded-foldable, and Android 16 ignores
 *  orientation/resizability restrictions there. RN dp ≡ Android dp. */
export const WIDE_SCREEN_MIN_DP = 600;

/** Max content-column width on wide screens — matches the web portal's
 *  `max-w-2xl` (672px) single-column content width. `maxWidth` is a no-op on
 *  phones (every phone window is narrower), so it can be applied
 *  unconditionally. */
export const CONTENT_MAX_WIDTH = 672;

/** Max width for BottomSheet/ActionSheet overlays on wide screens; a capped
 *  sheet floats centered instead of spanning edge-to-edge. */
export const SHEET_MAX_WIDTH = 640;
