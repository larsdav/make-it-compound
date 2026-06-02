/**
 * Thin wrapper around expo-haptics with sane defaults. Use sparingly —
 * Apple's HIG recommends haptics for confirmation / selection, not for
 * every tap.
 */

import * as Haptics from "expo-haptics";

export function selectionHaptic() {
  Haptics.selectionAsync().catch(() => {});
}
export function successHaptic() {
  Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
}
export function errorHaptic() {
  Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error).catch(() => {});
}
export function warningHaptic() {
  Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning).catch(() => {});
}
export function tapHaptic() {
  Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
}
