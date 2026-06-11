/**
 * Download an authenticated PDF to the cache directory and hand it to the
 * native share sheet. fetch() can't pass a binary to expo-sharing, so this
 * goes through expo-file-system's download (which CAN carry the Bearer
 * header the API requires).
 */

import { File, Paths } from "expo-file-system";
import * as Sharing from "expo-sharing";
import { getAccessToken } from "./supabase";

export async function sharePdf(url: string, filename: string): Promise<void> {
  const token = await getAccessToken();
  const destination = new File(Paths.cache, filename);
  if (destination.exists) destination.delete();

  const file = await File.downloadFileAsync(url, destination, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });

  await Sharing.shareAsync(file.uri, { mimeType: "application/pdf" });
}
