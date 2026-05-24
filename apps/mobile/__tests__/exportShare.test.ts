/**
 * shareTextAsFile writes to cache + calls Sharing.shareAsync.
 */

const writeAsStringAsync = jest.fn();
const isAvailableAsync   = jest.fn();
const shareAsync         = jest.fn();

jest.mock("expo-file-system", () => ({
  cacheDirectory: "file:///cache/",
  writeAsStringAsync: (...args: unknown[]) => writeAsStringAsync(...args),
  EncodingType: { UTF8: "utf8" },
}));
jest.mock("expo-sharing", () => ({
  isAvailableAsync: (...args: unknown[]) => isAvailableAsync(...args),
  shareAsync:       (...args: unknown[]) => shareAsync(...args),
}));

import { shareTextAsFile } from "@/util/exportShare";

beforeEach(() => {
  jest.clearAllMocks();
  isAvailableAsync.mockResolvedValue(true);
  writeAsStringAsync.mockResolvedValue(undefined);
  shareAsync.mockResolvedValue(undefined);
});

describe("shareTextAsFile", () => {
  it("writes the payload to cacheDirectory + filename and invokes Sharing", async () => {
    await shareTextAsFile("a,b,c\n1,2,3", "compound-2026-05.csv");
    expect(writeAsStringAsync).toHaveBeenCalledWith(
      "file:///cache/compound-2026-05.csv",
      "a,b,c\n1,2,3",
      { encoding: "utf8" },
    );
    expect(shareAsync).toHaveBeenCalledWith(
      "file:///cache/compound-2026-05.csv",
      expect.objectContaining({ mimeType: "text/csv", dialogTitle: "compound-2026-05.csv" }),
    );
  });

  it("throws a clear error when Sharing is unavailable", async () => {
    isAvailableAsync.mockResolvedValue(false);
    await expect(shareTextAsFile("x", "x.csv")).rejects.toThrow(/Sharing isn't available/);
  });

  it("uses the supplied mimeType + falls back UTI when not CSV", async () => {
    await shareTextAsFile("hello", "note.txt", "text/plain");
    expect(shareAsync).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ mimeType: "text/plain", UTI: "public.plain-text" }),
    );
  });
});
