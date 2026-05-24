/**
 * Save a CSV / text payload to the app's cache directory and surface
 * the system share sheet (AirDrop / Mail / Files / etc.). Used by the
 * transactions export action.
 *
 * Cache files are auto-evicted by the OS; we don't clean them up.
 */

import * as FileSystem from "expo-file-system";
import * as Sharing from "expo-sharing";

export async function shareTextAsFile(text: string, filename: string, mimeType = "text/csv"): Promise<void> {
  const uri = `${FileSystem.cacheDirectory}${filename}`;
  await FileSystem.writeAsStringAsync(uri, text, { encoding: FileSystem.EncodingType.UTF8 });
  if (!(await Sharing.isAvailableAsync())) {
    throw new Error("Sharing isn't available on this device.");
  }
  await Sharing.shareAsync(uri, {
    mimeType,
    dialogTitle: filename,
    UTI: mimeType === "text/csv" ? "public.comma-separated-values-text" : "public.plain-text",
  });
}
