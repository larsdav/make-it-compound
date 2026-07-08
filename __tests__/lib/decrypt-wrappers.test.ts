/**
 * decrypt group — degrade-on-failure for the two non-sensitive decrypt wrappers.
 *
 * lib/encryption.decrypt() returns the raw `enc:v<N>:…` ciphertext (it does NOT
 * throw) for the coaching_notes + home_value_address domains — only credential
 * domains throw. The domain read helpers must therefore degrade rather than
 * surface ciphertext gibberish:
 *   • dbGetHomeValueAddress   → hides the address (returns null)
 *   • the session-note reads  → substitute a safe placeholder (NOTE_DECRYPT_FAILED)
 */

import { createMockEnv, mockD1Database } from "../../__mocks__/cfEnvMock";

const env = createMockEnv();

jest.mock("@/lib/cf-context", () => ({
  getEnv:      () => env,
  getEnvAsync: () => Promise.resolve(env),
}));

// Partial mock: keep the real module (crucially the real isEncrypted, which the
// home-value wrapper uses) but let each test steer what the two decrypt wrappers
// return, so we can simulate a decrypt failure (raw `enc:v…` ciphertext returned)
// vs. a clean decrypt.
jest.mock("@/lib/encryption", () => {
  const actual = jest.requireActual("@/lib/encryption");
  return {
    ...actual,
    decryptHomeValueAddress: jest.fn(),
    decryptSessionNote: jest.fn(),
  };
});

import { decryptHomeValueAddress, decryptSessionNote } from "@/lib/encryption";
import { dbGetHomeValueAddress } from "@/lib/mutations/home-value";
import {
  listSessionNotes,
  getSessionNote,
  NOTE_DECRYPT_FAILED,
} from "@/lib/coach/session-notes";

const mockDecryptAddress = decryptHomeValueAddress as jest.Mock;
const mockDecryptNote = decryptSessionNote as jest.Mock;

const USER = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const ACCT = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbb01";
// A well-formed but undecryptable value: decrypt() returns the stored ciphertext
// verbatim when the key is wrong / the data is corrupt for a non-sensitive domain.
const RAW_CIPHERTEXT = "enc:v1:aabbccddeeff00112233:445566778899aabbccddeeff:0011";

beforeEach(() => {
  jest.clearAllMocks();
});

describe("dbGetHomeValueAddress — decrypt-failure degrade (address hidden)", () => {
  it("returns the plaintext address on a successful decrypt", async () => {
    const db = mockD1Database();
    db._stmt.first.mockResolvedValueOnce({ home_value_address_encrypted: "enc:v1:stored" });
    mockDecryptAddress.mockReturnValueOnce("742 Evergreen Terrace");

    expect(await dbGetHomeValueAddress(db as never, USER, ACCT)).toBe("742 Evergreen Terrace");
  });

  it("returns null (hides the address) when decrypt fails and hands back ciphertext", async () => {
    const db = mockD1Database();
    db._stmt.first.mockResolvedValueOnce({ home_value_address_encrypted: "enc:v1:stored" });
    mockDecryptAddress.mockReturnValueOnce(RAW_CIPHERTEXT); // decrypt failed

    expect(await dbGetHomeValueAddress(db as never, USER, ACCT)).toBeNull();
  });

  it("returns null without decrypting when there is no linked address", async () => {
    const db = mockD1Database();
    db._stmt.first.mockResolvedValueOnce(null);

    expect(await dbGetHomeValueAddress(db as never, USER, ACCT)).toBeNull();
    expect(mockDecryptAddress).not.toHaveBeenCalled();
  });
});

describe("session-note reads — decrypt-failure degrade (safe placeholder)", () => {
  function noteRow(note: string) {
    return {
      id: "n1", coach_id: "c1", client_id: "cli1", note,
      session_date: "2026-05-01", created_at: "x", updated_at: "x",
    };
  }

  it("getSessionNote substitutes the placeholder when decrypt fails", async () => {
    env.DB_SESSIONS._stmt.first.mockResolvedValueOnce(noteRow("enc:v1:cipher"));
    mockDecryptNote.mockReturnValueOnce(RAW_CIPHERTEXT); // still ciphertext

    const row = await getSessionNote("c1", "n1");
    expect(row?.note).toBe(NOTE_DECRYPT_FAILED);
  });

  it("getSessionNote returns the decrypted body on success", async () => {
    env.DB_SESSIONS._stmt.first.mockResolvedValueOnce(noteRow("enc:v1:cipher"));
    mockDecryptNote.mockReturnValueOnce("Discussed the emergency fund");

    const row = await getSessionNote("c1", "n1");
    expect(row?.note).toBe("Discussed the emergency fund");
  });

  it("listSessionNotes degrades each undecryptable row independently", async () => {
    env.DB_SESSIONS._stmt.all.mockResolvedValueOnce({
      results: [noteRow("enc:v1:good"), noteRow("enc:v2:bad")],
      meta: {}, success: true,
    });
    mockDecryptNote
      .mockReturnValueOnce("Reviewed the budget") // row 1 decrypts cleanly
      .mockReturnValueOnce(RAW_CIPHERTEXT);        // row 2 fails → ciphertext

    const rows = await listSessionNotes("c1", "cli1");
    expect(rows.map((r) => r.note)).toEqual(["Reviewed the budget", NOTE_DECRYPT_FAILED]);
  });
});
