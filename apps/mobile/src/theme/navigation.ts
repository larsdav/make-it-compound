/**
 * Shared header options for nested expo-router Stacks so every pushed screen
 * gets the same Inter title, cream background, back-tint, and flat (no
 * shadow) treatment as the tab headers. Spread into a Stack's screenOptions.
 */

import { colors } from "./colors";
import { typography } from "./typography";

export const stackHeaderOptions = {
  headerStyle:        { backgroundColor: colors.surface.background },
  headerTitleStyle:   { ...typography.h2, color: colors.brand.black },
  headerTitleAlign:   "center" as const,
  headerTintColor:    colors.brand.green,
  headerShadowVisible: false,
  contentStyle:       { backgroundColor: colors.surface.background },
};
