/**
 * Tests for lib/mutations/accounts.ts — the editable property-address column.
 *
 * Regression (2026-06-25 report): a manually-valued home had no way to edit its
 * street address. The address is a plain account attribute now, threaded through
 * dbCreateAccount/dbUpdateAccount as `addressEncrypted`. The invariant that
 * matters: a NON-property edit (addressEncrypted === undefined) must NOT touch
 * the address column, while a property edit must write it (a blank → null).
 */

import { dbCreateAccount, dbUpdateAccount } from "@/lib/mutations/accounts";
import { mockD1Database } from "../../../__mocks__/cfEnvMock";

const USER = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const ACCT = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbb01";

const BASE = {
  name: "Home",
  institutionName: "",
  mask: "",
  type: "other",
  subtype: "property",
  currentBalanceCents: 45_000_000,
  availableBalanceCents: null,
};

describe("dbCreateAccount address column", () => {
  it("inserts the encrypted address into home_value_address_encrypted", async () => {
    const db = mockD1Database();
    db._stmt.run.mockResolvedValue({ success: true, meta: { changes: 1 } });

    await dbCreateAccount(db as never, USER, { ...BASE, addressEncrypted: "ENC_ADDR" });

    const sql = db.prepare.mock.calls[0][0] as string;
    expect(sql).toContain("home_value_address_encrypted");
    expect(db._stmt.bind.mock.calls[0]).toContain("ENC_ADDR");
  });

  it("binds null when no address is provided", async () => {
    const db = mockD1Database();
    db._stmt.run.mockResolvedValue({ success: true, meta: { changes: 1 } });

    await dbCreateAccount(db as never, USER, BASE);

    // The column is always in the INSERT; the value is null for non-property /
    // address-less creates.
    const binds = db._stmt.bind.mock.calls[0];
    expect(binds[binds.length - 1]).toBeNull();
  });
});

describe("dbUpdateAccount address column", () => {
  it("writes the address column when a property edit supplies one", async () => {
    const db = mockD1Database();
    db._stmt.run.mockResolvedValue({ success: true, meta: { changes: 1 } });

    await dbUpdateAccount(db as never, USER, ACCT, { ...BASE, addressEncrypted: "ENC_ADDR" });

    const sql = db.prepare.mock.calls[0][0] as string;
    expect(sql).toContain("home_value_address_encrypted = ?");
    expect(db._stmt.bind.mock.calls[0]).toContain("ENC_ADDR");
  });

  it("clears the address (null) when a property edit blanks it", async () => {
    const db = mockD1Database();
    db._stmt.run.mockResolvedValue({ success: true, meta: { changes: 1 } });

    await dbUpdateAccount(db as never, USER, ACCT, { ...BASE, addressEncrypted: null });

    const sql = db.prepare.mock.calls[0][0] as string;
    expect(sql).toContain("home_value_address_encrypted = ?");
  });

  it("does NOT touch the address column for a non-property edit (no-clobber)", async () => {
    const db = mockD1Database();
    db._stmt.run.mockResolvedValue({ success: true, meta: { changes: 1 } });

    // addressEncrypted omitted → a checking-account edit must leave the column alone.
    await dbUpdateAccount(db as never, USER, ACCT, {
      name: "Chase",
      institutionName: "Chase",
      mask: "",
      type: "depository",
      subtype: "checking",
      currentBalanceCents: 1000,
      availableBalanceCents: null,
    });

    const sql = db.prepare.mock.calls[0][0] as string;
    expect(sql).not.toContain("home_value_address_encrypted");
  });
});
