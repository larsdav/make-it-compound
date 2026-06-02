/**
 * shareTextAsFile writes to cache + calls Sharing.shareAsync.
 *
 * Variable-naming: jest.mock factories only allow `mock`-prefixed
 * references to outer scope.
 */

const mockWriteAsStringAsync = jest.fn();
const mockIsAvailableAsync   = jest.fn();
const mockShareAsync         = jest.fn();

jest.mock("expo-file-system", () => ({
  cacheDirectory:     "file:///cache/",
  writeAsStringAsync: (...args: unknown[]) => mockWriteAsStringAsync(...args),
  EncodingType:       { UTF8: "utf8" },
}));
jest.mock("expo-sharing", () => ({
  isAvailableAsync: (...args: unknown[]) => mockIsAvailableAsync(...args),
  shareAsync:       (...args: unknown[]) => mockShareAsync(...args),
}));

import { shareTextAsFile } from "@/util/exportShare";

beforeEach(() => {
  jest.clearAllMocks();
  mockIsAvailableAsync.mockResolvedValue(true);
  mockWriteAsStringAsync.mockResolvedValue(undefined);
  mockShareAsync.mockResolvedValue(undefined);
});

describe("shareTextAsFile", () => {
  it("writes the payload to cacheDirectory + filename and invokes Sharing", async () => {
    await shareTextAsFile("a,b,c\n1,2,3", "compound-2026-05.csv");
    expect(mockWriteAsStringAsync).toHaveBeenCalledWith(
      "file:///cache/compound-2026-05.csv",
      "a,b,c\n1,2,3",
      { encoding: "utf8" },
    );
    expect(mockShareAsync).toHaveBeenCalledWith(
      "file:///cache/compound-2026-05.csv",
      expect.objectContaining({ mimeType: "text/csv", dialogTitle: "compound-2026-05.csv" }),
    );
  });

  it("throws a clear error when Sharing is unavailable", async () => {
    mockIsAvailableAsync.mockResolvedValue(false);
    await expect(shareTextAsFile("x", "x.csv")).rejects.toThrow(/Sharing isn't available/);
  });

  it("uses the supplied mimeType + falls back UTI when not CSV", async () => {
    await shareTextAsFile("hello", "note.txt", "text/plain");
    expect(mockShareAsync).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ mimeType: "text/plain", UTI: "public.plain-text" }),
    );
  });
});
