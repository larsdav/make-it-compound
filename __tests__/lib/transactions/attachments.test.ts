/**
 * Attachment helpers (lib/transactions/attachments.ts) — the pure guards the
 * upload route trusts:
 *   1. Magic-byte sniffing accepts exactly JPEG/PNG/WebP/PDF and rejects
 *      spoofed content-types (SVG/zip/HEIC → null)
 *   2. Filename sanitization strips paths + control chars and never returns
 *      an empty name
 *   3. R2 keys are uploader-prefixed (`receipts/<uploader>/…`) — the
 *      account-deletion sweep depends on this exact shape
 */

import {
  sniffAttachmentType,
  sanitizeFilename,
  attachmentR2Key,
  ATTACHMENT_MAX_BYTES,
  ATTACHMENT_MAX_PER_TXN,
} from "@/lib/transactions/attachments";

describe("sniffAttachmentType", () => {
  it("identifies JPEG", () => {
    expect(sniffAttachmentType(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00]))).toBe("image/jpeg");
  });
  it("identifies PNG", () => {
    expect(sniffAttachmentType(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1]))).toBe("image/png");
  });
  it("identifies WebP (RIFF….WEBP)", () => {
    const b = new Uint8Array(16);
    b.set([0x52, 0x49, 0x46, 0x46], 0);
    b.set([0x57, 0x45, 0x42, 0x50], 8);
    expect(sniffAttachmentType(b)).toBe("image/webp");
  });
  it("identifies PDF", () => {
    expect(sniffAttachmentType(new TextEncoder().encode("%PDF-1.7 rest"))).toBe("application/pdf");
  });
  it("rejects SVG/zip/HEIC/anything else", () => {
    expect(sniffAttachmentType(new TextEncoder().encode("<svg xmlns=…>"))).toBeNull();
    expect(sniffAttachmentType(new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0, 0, 0, 0]))).toBeNull(); // zip
    expect(sniffAttachmentType(new Uint8Array([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70]))).toBeNull(); // heic ftyp
    expect(sniffAttachmentType(new Uint8Array([]))).toBeNull();
  });
});

describe("sanitizeFilename", () => {
  it("strips directory traversal and control chars", () => {
    expect(sanitizeFilename("../../etc/passwd")).toBe("passwd");
    expect(sanitizeFilename("C:\\Users\\x\\receipt.pdf")).toBe("receipt.pdf");
    expect(sanitizeFilename("re\u0000ce\u001fipt.jpg")).toBe("receipt.jpg");
  });
  it("never returns empty", () => {
    expect(sanitizeFilename("")).toBe("receipt");
    expect(sanitizeFilename("///")).toBe("receipt");
  });
  it("caps length at 120", () => {
    expect(sanitizeFilename("x".repeat(300)).length).toBe(120);
  });
});

describe("attachmentR2Key", () => {
  it("is uploader-prefixed with the deletion-sweep shape", () => {
    expect(attachmentR2Key("u1", "t1", "a1", "image/webp")).toBe("receipts/u1/t1/a1.webp");
    expect(attachmentR2Key("u1", "t1", "a2", "application/pdf")).toBe("receipts/u1/t1/a2.pdf");
  });
});

describe("caps", () => {
  it("pin the documented limits (5 MB, 3 per transaction)", () => {
    expect(ATTACHMENT_MAX_BYTES).toBe(5 * 1024 * 1024);
    expect(ATTACHMENT_MAX_PER_TXN).toBe(3);
  });
});
